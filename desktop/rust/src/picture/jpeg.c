/* A page is read band by band, so that the editor can draw the first rows
 * while the last ones are still being decoded. libjpeg reports a damaged
 * file by leaving through its error handler. That jump stays in this file
 * and never crosses a Rust frame. */
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include "jpeglib.h"

struct reader {
  struct jpeg_decompress_struct image;
  struct jpeg_error_mgr errors;
  struct jpeg_progress_mgr progress;
  jmp_buf leave;
};

static void stop(j_common_ptr common) {
  longjmp(((struct reader *)common->client_data)->leave, 1);
}
/* A warning means missing or invalid data. The platform's own decoder
 * decides what to show for such a file. */
static void message(j_common_ptr common, int level) {
  if (level < 0) stop(common);
}
static void quiet(j_common_ptr common) { (void)common; }
static void watch(j_common_ptr common) {
  if (((j_decompress_ptr)common)->input_scan_number > 500) stop(common);
}

void typer_jpeg_close(struct reader *r) {
  if (!r) return;
  jpeg_destroy_decompress(&r->image);
  free(r);
}
/* Keep the owning pointer outside the frame that handles a libjpeg
 * jump, including failures during initialization of the decompressor. */
static int read_header(struct reader *r, const unsigned char *data, unsigned long size) {
  if (setjmp(r->leave)) return 0;
  jpeg_create_decompress(&r->image);
  r->progress.progress_monitor = watch;
  r->image.progress = &r->progress;
  jpeg_mem_src(&r->image, data, size);
  return jpeg_read_header(&r->image, TRUE) == JPEG_HEADER_OK;
}
/* The bytes must outlive the reader. `space` is a J_COLOR_SPACE. */
struct reader *typer_jpeg_open(const unsigned char *data, unsigned long size, int *width, int *height, int *space) {
  struct reader *r = calloc(1, sizeof *r);
  if (!r) return NULL;
  r->image.err = jpeg_std_error(&r->errors);
  r->errors.error_exit = stop;
  r->errors.emit_message = message;
  r->errors.output_message = quiet;
  r->image.client_data = r;
  if (!read_header(r, data, size)) {
    typer_jpeg_close(r);
    return NULL;
  }
  *width = (int)r->image.image_width;
  *height = (int)r->image.image_height;
  *space = (int)r->image.jpeg_color_space;
  return r;
}
int typer_jpeg_start(struct reader *r, int channels) {
  if (setjmp(r->leave)) return 0;
  r->image.out_color_space = channels == 1 ? JCS_GRAYSCALE : channels == 3 ? JCS_RGB : JCS_EXT_RGBA;
  r->image.dct_method = JDCT_ISLOW;
  return jpeg_start_decompress(&r->image) && r->image.output_components == channels;
}
int typer_jpeg_rows(struct reader *r, unsigned char *rows, unsigned long stride, int count) {
  if (setjmp(r->leave)) return 0;
  for (int i = 0; i < count;) {
    JSAMPROW next[8];
    int n = 0;
    for (; n < 8 && i + n < count; n++) next[n] = rows + (unsigned long)(i + n) * stride;
    n = (int)jpeg_read_scanlines(&r->image, next, (JDIMENSION)n);
    if (n <= 0) return 0;
    i += n;
  }
  if (r->image.output_scanline == r->image.output_height) return jpeg_finish_decompress(&r->image);
  return 1;
}
