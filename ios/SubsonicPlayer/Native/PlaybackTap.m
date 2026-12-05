#import "PlaybackTap.h"
#import "SubsonicAudio.h"
#import <MediaToolbox/MediaToolbox.h>
#import <math.h>
#import <objc/runtime.h>
#import <os/lock.h>
#import <stdatomic.h>

enum { BandCount = 16, BlockFrames = 256 };
enum { StemCount = 4, StemRate = 44100, StemPageFrames = 4096, StemPageCount = 4 };

extern void *subsonic_ios_stems_open(const char *directory, const char *source);
extern void subsonic_ios_stems_close(void *reader);
extern bool subsonic_ios_stems_read(void *reader, uint64_t start, size_t frames, float (*output)[2]);

typedef float StemSamples[StemCount][StemPageFrames][2];

typedef struct {
  int64_t index;
  StemSamples *samples;
} StemPage;

@interface PlaybackStems : NSObject {
@public
  os_unfair_lock lock;
  _Atomic int64_t requestedFrame;
  _Atomic bool enabled;
  uint64_t generation;
  float deltas[StemCount];
  StemPage pages[StemPageCount];
@private
  NSString *directory;
  NSString *source;
  dispatch_source_t prefetch;
}
- (void)configureDirectory:(NSString *)nextDirectory source:(NSString *)nextSource
                     deltas:(const float *)nextDeltas frame:(int64_t)frame;
@end

@implementation PlaybackStems

- (instancetype)init {
  self = [super init];
  if (self) {
    lock = (os_unfair_lock)OS_UNFAIR_LOCK_INIT;
    atomic_init(&requestedFrame, 0);
    atomic_init(&enabled, false);
    for (size_t i = 0; i < StemPageCount; ++i) { pages[i].index = -1; }
  }
  return self;
}

- (void)dealloc {
  if (prefetch) { dispatch_source_cancel(prefetch); }
  for (size_t i = 0; i < StemPageCount; ++i) { free(pages[i].samples); }
}

- (bool)fillPages:(void *)reader generation:(uint64_t)expected scratch:(StemSamples **)scratch {
  int64_t firstPage = atomic_load_explicit(&requestedFrame, memory_order_relaxed) / StemPageFrames;
  // Leave the previous page available while the worker prefetches the next two.
  for (int64_t index = firstPage; index < firstPage + StemPageCount - 1; ++index) {
    int64_t requestedPage = atomic_load_explicit(&requestedFrame, memory_order_relaxed) / StemPageFrames;
    if (requestedPage < firstPage || requestedPage >= firstPage + StemPageCount - 1) { break; }
    StemPage *page = &pages[index % StemPageCount];
    os_unfair_lock_lock(&lock);
    bool current = expected == generation;
    bool cached = page->index == index;
    os_unfair_lock_unlock(&lock);
    if (!current) { return false; }
    if (cached) { continue; }
    if (!*scratch) { *scratch = malloc(sizeof(StemSamples)); }
    if (!*scratch || !subsonic_ios_stems_read(reader, (uint64_t)index * StemPageFrames,
                                            StemPageFrames, (**scratch)[0])) { return false; }

    os_unfair_lock_lock(&lock);
    if (expected == generation) {
      StemSamples *previous = page->samples;
      *page = (StemPage){ .index = index, .samples = *scratch };
      *scratch = previous;
    }
    os_unfair_lock_unlock(&lock);
  }
  return true;
}

- (void)configureDirectory:(NSString *)nextDirectory source:(NSString *)nextSource
                     deltas:(const float *)nextDeltas frame:(int64_t)frame {
  bool changed = nextDirectory ? ![directory isEqualToString:nextDirectory] || ![source isEqualToString:nextSource]
                               : directory != nil;
  os_unfair_lock_lock(&lock);
  memcpy(deltas, nextDeltas, sizeof(deltas));
  if (changed) {
    for (size_t i = 0; i < StemPageCount; ++i) { pages[i].index = -1; }
    ++generation;
    atomic_store_explicit(&requestedFrame, frame, memory_order_relaxed);
  }
  uint64_t expected = generation;
  atomic_store_explicit(&enabled, nextDirectory != nil, memory_order_relaxed);
  os_unfair_lock_unlock(&lock);
  if (!changed) { return; }

  if (prefetch) { dispatch_source_cancel(prefetch); }
  prefetch = nil;
  directory = [nextDirectory copy];
  source = [nextSource copy];
  if (!directory || !source) { return; }

  static dispatch_queue_t queue;
  static dispatch_once_t once;
  // Readers and scratch buffers stay on the worker queue for their entire lifetime.
  dispatch_once(&once, ^{
    queue = dispatch_queue_create("com.subsonic.player.stem-prefetch",
      dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
  });
  prefetch = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, queue);
  dispatch_source_set_timer(prefetch, DISPATCH_TIME_NOW, 20 * NSEC_PER_MSEC, 5 * NSEC_PER_MSEC);
  __weak PlaybackStems *weakPlayback = self;
  __weak dispatch_source_t weakTimer = prefetch;
  __block void *reader = NULL;
  __block StemSamples *scratch = NULL;
  dispatch_source_set_event_handler(prefetch, ^{
    PlaybackStems *playback = weakPlayback;
    if (playback && !reader) { reader = subsonic_ios_stems_open(nextDirectory.fileSystemRepresentation,
                                                               nextSource.fileSystemRepresentation); }
    if (!reader || ![playback fillPages:reader generation:expected scratch:&scratch]) {
      dispatch_source_t timer = weakTimer;
      if (timer) { dispatch_source_cancel(timer); }
    }
  });
  dispatch_source_set_cancel_handler(prefetch, ^{
    subsonic_ios_stems_close(reader);
    free(scratch);
  });
  dispatch_activate(prefetch);
}

@end

static char stemsKey;

static PlaybackStems *playbackStems(AVPlayerItem *item) {
  PlaybackStems *stems = objc_getAssociatedObject(item, &stemsKey);
  if (!stems) {
    stems = [PlaybackStems new];
    objc_setAssociatedObject(item, &stemsKey, stems, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  }
  return stems;
}

void SubsonicSetPlaybackStems(AVPlayerItem *item, NSString *directory, NSString *source,
                             NSArray<NSNumber *> *gains, uint8_t muted) {
  float deltas[StemCount] = {0};
  if (directory && source && gains.count == StemCount) {
    for (size_t i = 0; i < StemCount; ++i) {
      deltas[i] = (muted & (1 << i)) ? -1 : powf(10, gains[i].floatValue / 20) - 1;
    }
  } else {
    directory = nil;
    source = nil;
  }
  double seconds = CMTimeGetSeconds(item.currentTime);
  int64_t frame = isfinite(seconds) && seconds > 0 ? (int64_t)(seconds * StemRate) : 0;
  [playbackStems(item) configureDirectory:directory source:source deltas:deltas frame:frame];
}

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
  void *stems;
  uint64_t stemGeneration;
  float stemDeltas[StemCount];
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

static void tapInit(MTAudioProcessingTapRef tap, void *clientInfo, void **storage) {
  PlaybackTap *state = calloc(1, sizeof(PlaybackTap));
  if (state) { state->stems = (__bridge_retained void *)((__bridge PlaybackStems *)clientInfo); }
  *storage = state;
}

static void tapFinalize(MTAudioProcessingTapRef tap) {
  PlaybackTap *state = MTAudioProcessingTapGetStorage(tap);
  if (!state) { return; }
  subsonic_ios_enhancement_free(state->enhancement);
  if (state->stems) { CFRelease(state->stems); }
  free(state);
}

static void tapPrepare(MTAudioProcessingTapRef tap, CMItemCount frames, const AudioStreamBasicDescription *format) {
  PlaybackTap *state = MTAudioProcessingTapGetStorage(tap);
  if (!state) { return; }
  subsonic_ios_enhancement_free(state->enhancement);
  void *stems = state->stems;
  memset(state, 0, sizeof(*state));
  state->stems = stems;
  state->format = *format;
  state->channels = format->mChannelsPerFrame;
  state->planar = (format->mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0;
  state->supported = format->mFormatID == kAudioFormatLinearPCM &&
    (format->mFormatFlags & kAudioFormatFlagIsFloat) && format->mBitsPerChannel == 32 &&
    state->channels >= 1 && state->channels <= 2 && isfinite(format->mSampleRate) && format->mSampleRate > 0;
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

static const StemSamples *samplesForFrame(const PlaybackStems *stems, int64_t frame) {
  int64_t index = frame / StemPageFrames;
  const StemPage *page = &stems->pages[index % StemPageCount];
  return page->index == index ? page->samples : NULL;
}

static bool remixBlock(PlaybackTap *state, PlaybackStems *stems, double start, size_t count) {
  // The worker only swaps complete pages. A busy or missing page leaves the decoder's PCM intact.
  if (!os_unfair_lock_trylock(&stems->lock)) { return false; }
  if (state->stemGeneration != stems->generation) {
    state->stemGeneration = stems->generation;
    memset(state->stemDeltas, 0, sizeof(state->stemDeltas));
  }
  bool adjusted = false;
  for (size_t stem = 0; stem < StemCount; ++stem) {
    adjusted |= stems->deltas[stem] != 0 || state->stemDeltas[stem] != 0;
  }
  bool mixed = false;
  if (adjusted) {
    double step = StemRate / state->format.mSampleRate;
    float ramp = fminf(1, (float)(1 / (0.005 * state->format.mSampleRate)));
    for (size_t i = 0; i < count; ++i) {
      double position = start + i * step;
      if (position < 0) { continue; }
      int64_t frame = (int64_t)position;
      const StemSamples *first = samplesForFrame(stems, frame);
      if (!first) { continue; }
      const StemSamples *next = samplesForFrame(stems, frame + 1);
      float fraction = (float)(position - frame);
      float correction[2] = {0};
      for (size_t stem = 0; stem < StemCount; ++stem) {
        float difference = stems->deltas[stem] - state->stemDeltas[stem];
        state->stemDeltas[stem] += fabsf(difference) < 0.0001f ? difference : ramp * difference;
        for (size_t channel = 0; channel < 2; ++channel) {
          float sample = (*first)[stem][frame % StemPageFrames][channel];
          if (next) { sample += fraction * ((*next)[stem][(frame + 1) % StemPageFrames][channel] - sample); }
          correction[channel] += state->stemDeltas[stem] * sample;
        }
      }
      if (state->channels == 1) { correction[0] = correction[1] = (correction[0] + correction[1]) * 0.5f; }
      state->pcm[2 * i] += correction[0];
      state->pcm[2 * i + 1] += correction[1];
      mixed = true;
    }
    if (!mixed) { memset(state->stemDeltas, 0, sizeof(state->stemDeltas)); }
  }
  os_unfair_lock_unlock(&stems->lock);
  return mixed;
}

static void tapProcess(MTAudioProcessingTapRef tap, CMItemCount frames, MTAudioProcessingTapFlags flags,
                       AudioBufferList *buffers, CMItemCount *processed, MTAudioProcessingTapFlags *outputFlags) {
  CMTimeRange range = kCMTimeRangeInvalid;
  if (MTAudioProcessingTapGetSourceAudio(tap, frames, buffers, outputFlags, &range, processed) != noErr) {
    *processed = 0;
    return;
  }
  PlaybackTap *state = MTAudioProcessingTapGetStorage(tap);
  if (!state || !state->supported || buffers->mNumberBuffers < (state->planar ? state->channels : 1)) { return; }
  updateSettings(state);
  PlaybackSettings current = state->settings;
  bool enhancement = state->enhancement && (current.enhance || current.spatial != 0);
  bool effects = current.equalizer || enhancement || current.bass != 0 || current.virtualizer != 0 || current.loudness != 0;
  __unsafe_unretained PlaybackStems *stems = (__bridge PlaybackStems *)state->stems;
  double start = CMTIMERANGE_IS_VALID(range) ? CMTimeGetSeconds(range.start) * StemRate : NAN;
  bool remix = stems && atomic_load_explicit(&stems->enabled, memory_order_relaxed) && isfinite(start);
  if (!effects && !remix) { return; }

  unsigned stride = state->planar ? 1 : state->channels;
  float *left = buffers->mBuffers[0].mData;
  float *right = state->channels == 1 ? left :
    (state->planar ? buffers->mBuffers[1].mData : (left ? left + 1 : NULL));
  if (!left || !right) { return; }
  if (remix && *processed > 0) {
    atomic_store_explicit(&stems->requestedFrame, (int64_t)fmax(0, start), memory_order_relaxed);
  }
  for (CMItemCount offset = 0; offset < *processed; offset += BlockFrames) {
    size_t count = (size_t)MIN(BlockFrames, *processed - offset);
    for (size_t i = 0; i < count; ++i) {
      size_t position = ((size_t)offset + i) * stride;
      state->pcm[2 * i] = left[position];
      state->pcm[2 * i + 1] = right[position];
    }
    bool mixed = remix && remixBlock(state, stems, start + offset * (StemRate / state->format.mSampleRate), count);
    if (!effects && !mixed) { continue; }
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
      PlaybackStems *stems = playbackStems(item);
      MTAudioProcessingTapCallbacks callbacks;
      callbacks.version = kMTAudioProcessingTapCallbacksVersion_0;
      callbacks.clientInfo = (__bridge void *)stems;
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
