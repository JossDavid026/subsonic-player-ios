#pragma once

#import <AVFoundation/AVFoundation.h>

NS_ASSUME_NONNULL_BEGIN
void SubsonicAttachPlaybackTap(AVPlayerItem *item);
void SubsonicSetPlaybackStems(AVPlayerItem *item, NSString * _Nullable directory,
                             NSString * _Nullable source, NSArray<NSNumber *> *gains, uint8_t muted);
void SubsonicSetEqualizer(NSArray<NSNumber *> *frequencies, NSArray<NSNumber *> *gains, BOOL enabled);
void SubsonicSetAudioEffects(float bass, float virtualizer, float loudness);
void SubsonicSetEnhancement(BOOL enabled, int32_t spatial, int32_t hrtf, int32_t comparison);
int32_t SubsonicEnhancementStatus(void);
NS_ASSUME_NONNULL_END
