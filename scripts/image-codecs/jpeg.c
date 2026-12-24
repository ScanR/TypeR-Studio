#include <stdio.h>
#include <stdlib.h>
#include <jpeglib.h>

// The worker instantiates a fresh module per file. A libjpeg error discards
// that instance and leaves the original browser export intact.
static void fail(j_common_ptr info) { __builtin_trap(); }
static unsigned char *output;
unsigned char *result(void) { return output; }

size_t optimize(unsigned char *input, size_t length) {
    struct jpeg_decompress_struct src;
    struct jpeg_compress_struct dst;
    struct jpeg_error_mgr error;
    src.err = dst.err = jpeg_std_error(&error);
    error.error_exit = fail;
    jpeg_create_decompress(&src);
    jpeg_mem_src(&src, input, length);
    for (int i = 0; i < 16; ++i) jpeg_save_markers(&src, JPEG_APP0 + i, 65535);
    jpeg_save_markers(&src, JPEG_COM, 65535);
    jpeg_read_header(&src, TRUE);
    if (src.image_width * src.image_height > 20000000 ||
        (src.jpeg_color_space != JCS_YCbCr && src.jpeg_color_space != JCS_GRAYSCALE)) return 0;
    jvirt_barray_ptr *coefficients = jpeg_read_coefficients(&src);
    jpeg_create_compress(&dst);
    jpeg_copy_critical_parameters(&src, &dst);
    jpeg_c_set_bool_param(&dst, JBOOLEAN_OPTIMIZE_SCANS, FALSE);
    // Detailed pages benefit from a separate pass for the upper frequencies.
    // Send all coefficient bits, including the final luminance refinement.
    static const jpeg_scan_info detailed[] = {
        {3, {0, 1, 2}, 0, 0, 0, 0},
        {1, {0}, 1, 18, 0, 1},
        {1, {0}, 19, 63, 0, 1},
        {1, {0}, 1, 63, 1, 0},
        {1, {1}, 1, 63, 0, 0},
        {1, {2}, 1, 63, 0, 0},
    };
    if (src.num_components == 3 && length > src.image_width * src.image_height / 5) {
        dst.scan_info = detailed;
        dst.num_scans = sizeof(detailed) / sizeof(detailed[0]);
    } else {
        jpeg_simple_progression(&dst);
    }
    dst.optimize_coding = TRUE;
    dst.write_JFIF_header = dst.write_Adobe_marker = FALSE;
    unsigned long size = 0;
    jpeg_mem_dest(&dst, &output, &size);
    jpeg_write_coefficients(&dst, coefficients);
    for (jpeg_saved_marker_ptr m = src.marker_list; m; m = m->next)
        jpeg_write_marker(&dst, m->marker, m->data, m->data_length);
    jpeg_finish_compress(&dst);
    jpeg_finish_decompress(&src);
    return size;
}
