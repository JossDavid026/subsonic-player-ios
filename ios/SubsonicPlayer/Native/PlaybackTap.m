#import "PlaybackTap.h"
#import "SubsonicAudio.h"
#import <MediaToolbox/MediaToolbox.h>
#import <math.h>
#import <os/lock.h>
#import <stdatomic.h>

enum { BandCount = 16, BlockFrames = 256 };

typedef struct {
  float frequencies[BandCount];
  float gains[BandCount];
  bool equalizer;
  bool enhance;
  float bass;
  float virtualizer;
  float loudness;
  int32_t spatial;
  int32_t hrtf;
  int32_t comparison;
  uint64_t revision;
} PlaybackSettings;

typedef struct {
  float b0, b1, b2, a1, a2;
  float z1[2], z2[2];
} Biquad;

typedef struct {
  AudioStreamBasicDescription format;
  PlaybackSettings settings;
  Biquad filters[BandCount + 1];
  void *enhancement;
  float pcm[BlockFrames * 2];
  float outputGain;
  unsigned channels;
  bool planar;
  bool supported;
} PlaybackTap;

static os_unfair_lock settingsLock = OS_UNFAIR_LOCK_INIT;
static PlaybackSettings settings = { .comparison = 1, .revision = 1 };
static _Atomic int32_t enhancementStatus;

void SubsonicSetEqualizer(NSArray<NSNumber *> *frequencies, NSArray<NSNumber *> *gains, BOOL enabled) {
  os_unfair_lock_lock(&settingsLock);
  settings.equalizer = enabled;
  for (unsigned i = 0; i < BandCount; ++i) {
    settings.frequencies[i] = i < frequencies.count ? frequencies[i].floatValue : 0;
    settings.gains[i] = i < gains.count ? gains[i].floatValue : 0;
  }
  settings.revision++;
  os_unfair_lock_unlock(&settingsLock);
}

void SubsonicSetAudioEffects(float bass, float virtualizer, float loudness) {
  os_unfair_lock_lock(&settingsLock);
  settings.bass = bass;
  settings.virtualizer = virtualizer;
  settings.loudness = loudness;
  settings.revision++;
  os_unfair_lock_unlock(&settingsLock);
}

void SubsonicSetEnhancement(BOOL enabled, int32_t spatial, int32_t hrtf, int32_t comparison) {
  os_unfair_lock_lock(&settingsLock);
  settings.enhance = enabled;
  settings.spatial = spatial;
  settings.hrtf = hrtf;
  settings.comparison = comparison;
  settings.revision++;
  os_unfair_lock_unlock(&settingsLock);
  atomic_store(&enhancementStatus, 0);
}

int32_t SubsonicEnhancementStatus(void) {
  return atomic_load(&enhancementStatus);
}

static void setFilter(Biquad *filter, float frequency, float decibels, double sampleRate) {
  if (frequency <= 0 || frequency >= sampleRate * 0.49 || decibels == 0) {
    *filter = (Biquad){ .b0 = 1 };
    return;
  }
  float omega = (float)(2 * M_PI * frequency / sampleRate);
  float cosine = cosf(omega);
  float alpha = sinf(omega) / (2 * 1.4f);
  float amplitude = powf(10, decibels / 40);
  float a0 = 1 + alpha / amplitude;
  *filter = (Biquad){
    .b0 = (1 + alpha * amplitude) / a0, .b1 = -2 * cosine / a0,
    .b2 = (1 - alpha * amplitude) / a0, .a1 = -2 * cosine / a0,
    .a2 = (1 - alpha / amplitude) / a0,
  };
}

static float filterSample(Biquad *filter, unsigned channel, float sample) {
  float result = filter->b0 * sample + filter->z1[channel];
  filter->z1[channel] = filter->b1 * sample - filter->a1 * result + filter->z2[channel];
  filter->z2[channel] = filter->b2 * sample - filter->a2 * result;
  return result;
}

static void updateSettings(PlaybackTap *state) {
  if (!os_unfair_lock_trylock(&settingsLock)) { return; }
  PlaybackSettings current = settings;
  os_unfair_lock_unlock(&settingsLock);
  if (current.revision == state->settings.revision) { return; }
  bool equalizerChanged = current.equalizer != state->settings.equalizer ||
    memcmp(current.gains, state->settings.gains, sizeof(current.gains)) ||
    memcmp(current.frequencies, state->settings.frequencies, sizeof(current.frequencies));
  if (equalizerChanged) {
    for (unsigned i = 0; i < BandCount; ++i) {
      setFilter(&state->filters[i], current.frequencies[i], current.equalizer ? current.gains[i] : 0, state->format.mSampleRate);
    }
  }
  if (current.bass != state->settings.bass) {
    setFilter(&state->filters[BandCount], 90, current.bass * 9, state->format.mSampleRate);
  }
  state->outputGain = powf(10, current.loudness / 20);
  state->settings = current;
}

static void tapInit(MTAudioProcessingTapRef tap, void *unused, void **storage) {
  *storage = calloc(1, sizeof(PlaybackTap));
}

static void tapFinalize(MTAudioProcessingTapRef tap) {
  PlaybackTap *state = MTAudioProcessingTapGetStorage(tap);
  if (!state) { return; }
  subsonic_ios_enhancement_free(state->enhancement);
  free(state);
}

static void tapPrepare(MTAudioProcessingTapRef tap, CMItemCount frames, const AudioStreamBasicDescription *format) {
  PlaybackTap *state = MTAudioProcessingTapGetStorage(tap);
  if (!state) { return; }
  subsonic_ios_enhancement_free(state->enhancement);
  memset(state, 0, sizeof(*state));
  state->format = *format;
  state->channels = format->mChannelsPerFrame;
  state->planar = (format->mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0;
  state->supported = format->mFormatID == kAudioFormatLinearPCM &&
    (format->mFormatFlags & kAudioFormatFlagIsFloat) && format->mBitsPerChannel == 32 &&
    state->channels >= 1 && state->channels <= 2;
  if (!state->supported) { return; }
  state->enhancement = subsonic_ios_enhancement_create((uint32_t)format->mSampleRate);
  state->outputGain = 1;
  for (unsigned i = 0; i <= BandCount; ++i) { state->filters[i].b0 = 1; }
  atomic_store(&enhancementStatus, 0);
}

static void tapUnprepare(MTAudioProcessingTapRef tap) {
  PlaybackTap *state = MTAudioProcessingTapGetStorage(tap);
  if (!state) { return; }
  subsonic_ios_enhancement_free(state->enhancement);
  state->enhancement = NULL;
}

static void tapProcess(MTAudioProcessingTapRef tap, CMItemCount frames, MTAudioProcessingTapFlags flags,
                       AudioBufferList *buffers, CMItemCount *processed, MTAudioProcessingTapFlags *outputFlags) {
  if (MTAudioProcessingTapGetSourceAudio(tap, frames, buffers, outputFlags, NULL, processed) != noErr) {
    *processed = 0;
    return;
  }
  PlaybackTap *state = MTAudioProcessingTapGetStorage(tap);
  if (!state || !state->supported || buffers->mNumberBuffers < (state->planar ? state->channels : 1)) { return; }
  updateSettings(state);
  PlaybackSettings current = state->settings;
  bool enhancement = state->enhancement && (current.enhance || current.spatial != 0);
  if (!current.equalizer && !enhancement && current.bass == 0 && current.virtualizer == 0 && current.loudness == 0) { return; }

  unsigned stride = state->planar ? 1 : state->channels;
  float *left = buffers->mBuffers[0].mData;
  float *right = state->channels == 1 ? left :
    (state->planar ? buffers->mBuffers[1].mData : (left ? left + 1 : NULL));
  if (!left || !right) { return; }
  for (CMItemCount offset = 0; offset < *processed; offset += BlockFrames) {
    size_t count = (size_t)MIN(BlockFrames, *processed - offset);
    for (size_t i = 0; i < count; ++i) {
      size_t position = ((size_t)offset + i) * stride;
      state->pcm[2 * i] = left[position];
      state->pcm[2 * i + 1] = right[position];
    }
    if (enhancement) {
      int32_t status = subsonic_ios_enhancement_process(state->enhancement, state->pcm, count,
        current.enhance, current.spatial, current.hrtf, current.comparison);
      atomic_store(&enhancementStatus, status);
    }
    for (size_t i = 0; i < count; ++i) {
      float frame[] = { state->pcm[2 * i], state->pcm[2 * i + 1] };
      for (unsigned channel = 0; channel < 2; ++channel) {
        if (current.equalizer) {
          for (unsigned band = 0; band < BandCount; ++band) {
            frame[channel] = filterSample(&state->filters[band], channel, frame[channel]);
          }
        }
        if (current.bass != 0) { frame[channel] = filterSample(&state->filters[BandCount], channel, frame[channel]); }
      }
      float side = (frame[0] - frame[1]) * current.virtualizer * 0.2f;
      size_t position = ((size_t)offset + i) * stride;
      left[position] = fmaxf(-1, fminf(1, (frame[0] + side) * state->outputGain));
      if (state->channels == 2) { right[position] = fmaxf(-1, fminf(1, (frame[1] - side) * state->outputGain)); }
    }
  }
}

void SubsonicAttachPlaybackTap(AVPlayerItem *item) {
  AVAsset *asset = item.asset;
  if ([asset isKindOfClass:AVURLAsset.class] && [((AVURLAsset *)asset).URL.pathExtension.lowercaseString isEqualToString:@"m3u8"]) { return; }
  [asset loadValuesAsynchronouslyForKeys:@[@"tracks"] completionHandler:^{
    AVAssetTrack *track = [asset tracksWithMediaType:AVMediaTypeAudio].firstObject;
    if (!track) { return; }
    dispatch_async(dispatch_get_main_queue(), ^{
      MTAudioProcessingTapCallbacks callbacks;
      callbacks.version = kMTAudioProcessingTapCallbacksVersion_0;
      callbacks.clientInfo = NULL;
      callbacks.init = tapInit;
      callbacks.finalize = tapFinalize;
      callbacks.prepare = tapPrepare;
      callbacks.unprepare = tapUnprepare;
      callbacks.process = tapProcess;
      MTAudioProcessingTapRef tap = NULL;
      if (MTAudioProcessingTapCreate(kCFAllocatorDefault, &callbacks,
          kMTAudioProcessingTapCreationFlag_PostEffects, &tap) != noErr || !tap) { return; }
      AVMutableAudioMixInputParameters *parameters = [AVMutableAudioMixInputParameters audioMixInputParametersWithTrack:track];
      parameters.audioTapProcessor = tap;
      CFRelease(tap);
      AVMutableAudioMix *mix = [AVMutableAudioMix audioMix];
      mix.inputParameters = @[parameters];
      item.audioMix = mix;
    });
  }];
}
