// A synchronous libretro frontend. Each 13-byte packet on stdin requests one game tick:
//   [gamepads: u8[4] (1P..4P), flags_and_count: u8 (bit7=muted, bits0..3=key_count 0..4), keys: u16le[4]]
// stdout carries a little-endian (width, height) pair followed by packed RGBA.
#include "vendor/libretro.h"
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define MINIAUDIO_IMPLEMENTATION
#define MA_NO_DECODING
#define MA_NO_ENCODING
#define MA_NO_WAV
#define MA_NO_FLAC
#define MA_NO_MP3
#define MA_NO_GENERATION
#define MA_NO_ENGINE
#define MA_NO_NODE_GRAPH
#define MA_NO_RESOURCE_MANAGER
#include "vendor/miniaudio.h"

// TIC-80 native screen is 240x136, or 256x144 with the overscan border enabled.
#define TIC80_MAX_WIDTH 256
#define TIC80_MAX_HEIGHT 144
// TIC-80 hardware supports up to 4 players and 4 simultaneous keyboard keys per tick.
#define TIC80_MAX_PLAYERS 4
#define TIC80_MAX_KEYS 4
#define TICK_PACKET_SIZE (TIC80_MAX_PLAYERS + 1 + TIC80_MAX_KEYS * 2)
#define AUDIO_SAMPLE_RATE 44100
#define AUDIO_CHANNELS 2
// Throttle continuous pmem writes to at most once per second (60 ticks),
// while still flushing immediately on the first change and before exit.
#define SAVE_THROTTLE_FRAMES 60

static uint8_t buttons[TIC80_MAX_PLAYERS];
static uint16_t active_keys[TIC80_MAX_KEYS];
static unsigned active_key_count;
static uint16_t prev_keys[TIC80_MAX_KEYS];
static unsigned prev_key_count;
static bool stopping, cart_error, audio_muted;
static FILE *audio_pipe;
static bool speaker_ready;
static ma_pcm_rb audio_rb;
static ma_device audio_dev;
static struct retro_frame_time_callback clock_callback;
static struct retro_keyboard_callback kbd_callback;

static void audio_data_callback(ma_device *dev, void *out, const void *in,
                                ma_uint32 frame_count) {
  (void)dev;
  (void)in;
  uint8_t *dst = (uint8_t *)out;
  ma_uint32 remaining = frame_count;
  const size_t frame_bytes = sizeof(int16_t) * AUDIO_CHANNELS;

  while (remaining > 0) {
    ma_uint32 to_read = remaining;
    void *src = NULL;
    if (ma_pcm_rb_acquire_read(&audio_rb, &to_read, &src) != MA_SUCCESS ||
        to_read == 0)
      break;
    if (audio_muted)
      memset(dst, 0, to_read * frame_bytes);
    else
      memcpy(dst, src, to_read * frame_bytes);
    ma_pcm_rb_commit_read(&audio_rb, to_read);
    dst += to_read * frame_bytes;
    remaining -= to_read;
  }
  if (remaining > 0)
    memset(dst, 0, remaining * frame_bytes);
}

static void init_speaker(void) {
  if (ma_pcm_rb_init(ma_format_s16, AUDIO_CHANNELS, AUDIO_SAMPLE_RATE / 10,
                     NULL, NULL, &audio_rb) != MA_SUCCESS)
    return;
  ma_device_config cfg = ma_device_config_init(ma_device_type_playback);
  cfg.playback.format = ma_format_s16;
  cfg.playback.channels = AUDIO_CHANNELS;
  cfg.sampleRate = AUDIO_SAMPLE_RATE;
  cfg.dataCallback = audio_data_callback;
  if (ma_device_init(NULL, &cfg, &audio_dev) != MA_SUCCESS) {
    ma_pcm_rb_uninit(&audio_rb);
    return;
  }
  if (ma_device_start(&audio_dev) != MA_SUCCESS) {
    ma_device_uninit(&audio_dev);
    ma_pcm_rb_uninit(&audio_rb);
    return;
  }
  speaker_ready = true;
}
static void log_message(enum retro_log_level level, const char *fmt, ...) {
  if (level < RETRO_LOG_WARN)
    return;
  if (level == RETRO_LOG_ERROR)
    cart_error = true;
  va_list args;
  va_start(args, fmt);
  vfprintf(stderr, fmt, args);
  va_end(args);
}
static bool environment(unsigned cmd, void *data) {
  switch (cmd) {
  case RETRO_ENVIRONMENT_SET_FRAME_TIME_CALLBACK:
    clock_callback = *(struct retro_frame_time_callback *)data;
    return true;
  case RETRO_ENVIRONMENT_SET_KEYBOARD_CALLBACK:
    kbd_callback = *(struct retro_keyboard_callback *)data;
    return true;
  case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT:
    return *(enum retro_pixel_format *)data == RETRO_PIXEL_FORMAT_XRGB8888;
  case RETRO_ENVIRONMENT_GET_LOG_INTERFACE:
    ((struct retro_log_callback *)data)->log = log_message;
    return true;
  case RETRO_ENVIRONMENT_GET_VARIABLE: {
    struct retro_variable *var = data;
    if (strcmp(var->key, "tic80_crop_border") != 0)
      return false;
    var->value = "enabled";
    return true;
  }
  case RETRO_ENVIRONMENT_GET_CAN_DUPE:
    *(bool *)data = true;
    return true;
  case RETRO_ENVIRONMENT_SHUTDOWN:
    stopping = true;
    return true;
  default:
    return false;
  }
}
static void video(const void *data, unsigned w, unsigned h, size_t pitch) {
  if (!data)
    w = h = 0;
  if (w > TIC80_MAX_WIDTH || h > TIC80_MAX_HEIGHT) {
    fprintf(stderr, "Invalid TIC-80 frame\n");
    exit(1);
  }
  uint8_t header[] = {w & 255, w >> 8, h & 255, h >> 8};
  if (fwrite(header, 1, sizeof(header), stdout) != sizeof(header)) {
    stopping = true;
    return;
  }
  for (unsigned y = 0; y < h; ++y) {
    const uint32_t *row = (const uint32_t *)((const uint8_t *)data + y * pitch);
    uint8_t rgba[TIC80_MAX_WIDTH * 4];
    for (unsigned x = 0; x < w; ++x) {
      rgba[x * 4] = row[x] >> 16;
      rgba[x * 4 + 1] = row[x] >> 8;
      rgba[x * 4 + 2] = row[x];
      rgba[x * 4 + 3] = 255;
    }
    if (fwrite(rgba, 4, w, stdout) != w) {
      stopping = true;
      return;
    }
  }
  if (fflush(stdout) != 0)
    stopping = true;
}
static size_t samples(const int16_t *data, size_t frames) {
  if (speaker_ready && !audio_muted) {
    const uint8_t *src = (const uint8_t *)data;
    size_t remaining = frames;
    const size_t frame_bytes = sizeof(int16_t) * AUDIO_CHANNELS;
    while (remaining > 0) {
      ma_uint32 to_write = (ma_uint32)remaining;
      void *dst = NULL;
      if (ma_pcm_rb_acquire_write(&audio_rb, &to_write, &dst) != MA_SUCCESS ||
          to_write == 0)
        break;
      memcpy(dst, src, to_write * frame_bytes);
      ma_pcm_rb_commit_write(&audio_rb, to_write);
      src += to_write * frame_bytes;
      remaining -= to_write;
    }
  }
  if (audio_pipe)
    fwrite(data, sizeof(int16_t) * AUDIO_CHANNELS, frames, audio_pipe);
  return frames;
}
static void sample(int16_t left, int16_t right) {
  const int16_t pair[] = {left, right};
  samples(pair, 1);
}
static void poll_input(void) {}
static bool has_key(const uint16_t *list, unsigned count, uint16_t key) {
  for (unsigned i = 0; i < count; ++i)
    if (list[i] == key)
      return true;
  return false;
}
static int16_t input(unsigned port, unsigned device, unsigned index,
                     unsigned id) {
  // Bit order matches TIC-80 default 1P controls (Up, Down, Left, Right, Z, X, A, S).
  // In the libretro TIC-80 core, RetroPad B/A/Y/X map to TIC-80 buttons A/B/X/Y.
  static const unsigned ids[] = {
      RETRO_DEVICE_ID_JOYPAD_UP,   RETRO_DEVICE_ID_JOYPAD_DOWN,
      RETRO_DEVICE_ID_JOYPAD_LEFT, RETRO_DEVICE_ID_JOYPAD_RIGHT,
      RETRO_DEVICE_ID_JOYPAD_B,    RETRO_DEVICE_ID_JOYPAD_A,
      RETRO_DEVICE_ID_JOYPAD_Y,    RETRO_DEVICE_ID_JOYPAD_X};
  if (index)
    return 0;
  if (device == RETRO_DEVICE_KEYBOARD)
    return port == 0 && has_key(active_keys, active_key_count, (uint16_t)id)
               ? 1
               : 0;
  if (device != RETRO_DEVICE_JOYPAD || port >= TIC80_MAX_PLAYERS)
    return 0;
  for (unsigned i = 0; i < 8; ++i)
    if (id == ids[i])
      return (buttons[port] >> i) & 1;
  return 0;
}
static bool flush_save(const char *path, const char *tmp, const uint8_t *ram,
                       uint8_t *saved, size_t save_size) {
  FILE *file = fopen(tmp, "wb");
  if (!file) {
    perror("save");
    return false;
  }
  size_t written = fwrite(ram, 1, save_size, file);
  if (fclose(file) || written != save_size || rename(tmp, path)) {
    perror("save");
    remove(tmp);
    return false;
  }
  memcpy(saved, ram, save_size);
  return true;
}
int main(int argc, char **argv) {
  signal(SIGPIPE, SIG_IGN);
  if (argc < 2)
    return 2;
  FILE *cart = fopen(argv[1], "rb");
  if (!cart) {
    perror(argv[1]);
    return 1;
  }
  fseek(cart, 0, SEEK_END);
  long size = ftell(cart);
  rewind(cart);
  if (size <= 0 || size > 32 * 1024 * 1024) {
    fprintf(stderr, "Invalid cart size\n");
    return 1;
  }
  void *bytes = malloc((size_t)size);
  if (!bytes || fread(bytes, 1, size, cart) != (size_t)size)
    return 1;
  fclose(cart);
  if (argc > 2) {
    if (strcmp(argv[2], "speaker") == 0 || strcmp(argv[2], "both") == 0)
      init_speaker();
    if (strcmp(argv[2], "pipe") == 0 || strcmp(argv[2], "both") == 0 ||
        strcmp(argv[2], "audio") == 0)
      audio_pipe = fdopen(3, "wb");
  }
  retro_set_environment(environment);
  retro_set_video_refresh(video);
  retro_set_audio_sample(sample);
  retro_set_audio_sample_batch(samples);
  retro_set_input_poll(poll_input);
  retro_set_input_state(input);
  retro_init();
  struct retro_game_info game = {
      .path = argv[1], .data = bytes, .size = (size_t)size};
  if (!retro_load_game(&game)) {
    fprintf(stderr, "TIC-80 could not load cartridge\n");
    return 1;
  }
  size_t save_size = retro_get_memory_size(RETRO_MEMORY_SAVE_RAM);
  uint8_t *ram = retro_get_memory_data(RETRO_MEMORY_SAVE_RAM);
  uint8_t *saved = NULL;
  char *tmp = NULL;
  if (argc > 3 && ram && save_size) {
    saved = malloc(save_size);
    tmp = malloc(strlen(argv[3]) + 32);
    if (!saved || !tmp)
      return 1;
    sprintf(tmp, "%s.%ld.tmp", argv[3], (long)getpid());
    FILE *file = fopen(argv[3], "rb");
    if (file) {
      if (fread(saved, 1, save_size, file) == save_size)
        memcpy(ram, saved, save_size);
      fclose(file);
    }
    memcpy(saved, ram, save_size);
  }
  unsigned frames_since_save = SAVE_THROTTLE_FRAMES;
  bool save_dirty = false;
  uint8_t pkt[TICK_PACKET_SIZE];
  while (!stopping && fread(pkt, 1, sizeof(pkt), stdin) == sizeof(pkt)) {
    for (unsigned p = 0; p < TIC80_MAX_PLAYERS; ++p)
      buttons[p] = pkt[p];
    audio_muted = (pkt[TIC80_MAX_PLAYERS] & 0x80) != 0;
    unsigned raw_count = pkt[TIC80_MAX_PLAYERS] & 0x0f;
    active_key_count = raw_count > TIC80_MAX_KEYS ? TIC80_MAX_KEYS : raw_count;
    for (unsigned i = 0; i < active_key_count; ++i) {
      unsigned offset = TIC80_MAX_PLAYERS + 1 + i * 2;
      active_keys[i] = (uint16_t)pkt[offset] | ((uint16_t)pkt[offset + 1] << 8);
    }
    if (kbd_callback.callback) {
      for (unsigned i = 0; i < prev_key_count; ++i) {
        if (!has_key(active_keys, active_key_count, prev_keys[i]))
          kbd_callback.callback(false, prev_keys[i], 0, 0);
      }
      for (unsigned i = 0; i < active_key_count; ++i) {
        if (!has_key(prev_keys, prev_key_count, active_keys[i])) {
          uint32_t ch = active_keys[i] >= 32 && active_keys[i] < 127
                            ? active_keys[i]
                            : 0;
          kbd_callback.callback(true, active_keys[i], ch, 0);
        }
      }
    }
    memcpy(prev_keys, active_keys, active_key_count * sizeof(uint16_t));
    prev_key_count = active_key_count;
    if (clock_callback.callback)
      clock_callback.callback(clock_callback.reference);
    retro_run();
    if (saved) {
      if (frames_since_save < SAVE_THROTTLE_FRAMES)
        frames_since_save++;
      if (!save_dirty && memcmp(saved, ram, save_size) != 0)
        save_dirty = true;
      if (save_dirty && frames_since_save >= SAVE_THROTTLE_FRAMES) {
        if (!flush_save(argv[3], tmp, ram, saved, save_size))
          return 1;
        save_dirty = false;
        frames_since_save = 0;
      }
    }
  }
  if (saved && (save_dirty || memcmp(saved, ram, save_size) != 0)) {
    if (!flush_save(argv[3], tmp, ram, saved, save_size))
      return 1;
  }
  if (speaker_ready) {
    ma_device_uninit(&audio_dev);
    ma_pcm_rb_uninit(&audio_rb);
  }
  retro_unload_game();
  retro_deinit();
  free(bytes);
  free(tmp);
  free(saved);
  return cart_error ? 1 : 0;
}
