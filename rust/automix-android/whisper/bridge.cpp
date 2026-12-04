#include "whisper.h"

#include <algorithm>
#include <cstdint>

extern "C" {

using Abort = bool (*)(void *);
using Progress = void (*)(void *, int);
using Segment = void (*)(void *, const char *, int64_t, int64_t, float);
using Token = void (*)(void *, const char *, int64_t, int64_t, float, float);

struct Callbacks {
    void *user;
    Abort abort;
    Progress progress;
};

void *subsonic_whisper_open(void *bytes, size_t size) {
    auto params = whisper_context_default_params();
    params.use_gpu = false;
    try {
        return whisper_init_from_buffer_with_params(bytes, size, params);
    } catch (...) {
        return nullptr;
    }
}

void subsonic_whisper_close(void *context) {
    whisper_free(static_cast<whisper_context *>(context));
}

int subsonic_whisper_run(void *context, const float *samples, int count,
        int threads, void *user, Abort abort, Progress progress, Segment segment, Token token,
        const char **language) {
    auto *whisper = static_cast<whisper_context *>(context);
    auto params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    params.n_threads = threads;
    params.language = "auto";
    params.no_context = true;
    params.token_timestamps = true;
    params.temperature_inc = 0.0f;
    params.print_progress = false;
    params.print_realtime = false;
    params.print_timestamps = false;
    params.print_special = false;
    Callbacks callbacks{user, abort, progress};
    params.abort_callback = [](void *opaque) {
        auto &cb = *static_cast<Callbacks *>(opaque);
        return cb.abort(cb.user);
    };
    params.abort_callback_user_data = &callbacks;
    params.progress_callback = [](whisper_context *, whisper_state *, int percent, void *opaque) {
        auto &cb = *static_cast<Callbacks *>(opaque);
        cb.progress(cb.user, percent);
    };
    params.progress_callback_user_data = &callbacks;
    params.encoder_begin_callback = [](whisper_context *, whisper_state *, void *opaque) {
        auto &cb = *static_cast<Callbacks *>(opaque);
        return !cb.abort(cb.user);
    };
    params.encoder_begin_callback_user_data = &callbacks;
    try {
        const int status = whisper_full(whisper, params, samples, count);
        if (status != 0 || abort(user)) {
            return status != 0 ? status : -1;
        }
        const int language_id = whisper_full_lang_id(whisper);
        *language = language_id < 0 ? nullptr : whisper_lang_str(language_id);
        for (int i = 0; i < whisper_full_n_segments(whisper); ++i) {
            if (abort(user)) {
                return -1;
            }
            const float speech = 1.0f - whisper_full_get_segment_no_speech_prob(whisper, i);
            if (speech < 0.45f) {
                continue;
            }
            float confidence = 0.0f;
            int text_tokens = 0;
            for (int t = 0; t < whisper_full_n_tokens(whisper, i); ++t) {
                auto data = whisper_full_get_token_data(whisper, i, t);
                if (data.id < whisper_token_eot(whisper)) {
                    confidence += data.p;
                    ++text_tokens;
                }
            }
            if (text_tokens == 0) {
                continue;
            }
            segment(user, whisper_full_get_segment_text(whisper, i),
                whisper_full_get_segment_t0(whisper, i), whisper_full_get_segment_t1(whisper, i),
                confidence / text_tokens * speech);
            for (int t = 0; t < whisper_full_n_tokens(whisper, i); ++t) {
                auto data = whisper_full_get_token_data(whisper, i, t);
                if (data.id < whisper_token_eot(whisper)) {
                    token(user, whisper_full_get_token_text(whisper, i, t),
                        data.t0, data.t1, data.p * speech, std::min(data.pt, data.ptsum));
                }
            }
        }
        return 0;
    } catch (...) {
        return -1;
    }
}

}
