#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef bool (*SubsonicProgress)(void *_Nullable, int32_t);

char *_Nullable subsonic_ios_run(const char *_Nonnull request, SubsonicProgress _Nullable callback, void *_Nullable user);
void subsonic_ios_free(char *_Nullable value);

void *_Nullable subsonic_ios_enhancement_create(uint32_t rate);
void subsonic_ios_enhancement_free(void *_Nullable dsp);
int32_t subsonic_ios_enhancement_process(void *_Nullable dsp, float *_Nonnull pcm, size_t frames,
                                        bool enabled, int32_t spatial, int32_t hrtf, int32_t comparison);
bool subsonic_ios_hrtf_available(void);
