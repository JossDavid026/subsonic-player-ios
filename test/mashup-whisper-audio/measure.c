#define _DEFAULT_SOURCE
#include <errno.h>
#include <stdio.h>
#include <sys/resource.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static double seconds_from_timeval(struct timeval value) {
    return (double)value.tv_sec + value.tv_usec / 1000000.0;
}

int main(int argc, char **argv) {
    if (argc < 2) return 2;
    struct timespec start, end;
    if (clock_gettime(CLOCK_MONOTONIC, &start) != 0) return 2;
    pid_t child = fork();
    if (child < 0) return 2;
    if (child == 0) {
        execvp(argv[1], argv + 1);
        perror(argv[1]);
        _exit(127);
    }
    int status;
    struct rusage usage;
    pid_t result;
    do { result = wait4(child, &status, 0, &usage); } while (result < 0 && errno == EINTR);
    if (result < 0 || clock_gettime(CLOCK_MONOTONIC, &end) != 0) return 2;
    fprintf(stderr, "Real time (s): %.6f\n", (end.tv_sec - start.tv_sec) + (end.tv_nsec - start.tv_nsec) / 1000000000.0);
    fprintf(stderr, "User time (s): %.6f\n", seconds_from_timeval(usage.ru_utime));
    fprintf(stderr, "System time (s): %.6f\n", seconds_from_timeval(usage.ru_stime));
    fprintf(stderr, "Max RSS (KiB): %ld\n", usage.ru_maxrss);
    if (WIFEXITED(status)) return WEXITSTATUS(status);
    return WIFSIGNALED(status) ? 128 + WTERMSIG(status) : 2;
}
