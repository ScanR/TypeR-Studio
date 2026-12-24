#include <stdlib.h>
#include "libdeflate.h"

static unsigned char *output;
unsigned char *result(void) { return output; }
size_t optimize(unsigned char *input, size_t length) {
    // Bound the cost of near-optimal parsing on large colour spreads.
    int level = length <= 6 * 1024 * 1024 ? 10 : 6;
    struct libdeflate_compressor *encoder = libdeflate_alloc_compressor(level);
    if (!encoder) return 0;
    size_t bound = libdeflate_zlib_compress_bound(encoder, length);
    output = malloc(bound);
    return output ? libdeflate_zlib_compress(encoder, input, length, output, bound) : 0;
}
