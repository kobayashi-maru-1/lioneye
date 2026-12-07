// Lioneye's PoB runtime: a small C host around pob-web's Lua 5.2 fork, compiled to
// WebAssembly with Emscripten. It gives log-api/src/pob-host.lua the same globals the
// exe's LuaJIT host gives it (log-api/src/pob.rs): host_dir, host_print, host_inflate,
// host_fetch, plus host_deflate. PoB's files live in Emscripten's in-memory file system,
// written there by the worker before the first call.
//
// Timeless jewel data isn't in the file system up front. When PoB asks for a jewel file
// that isn't there, host_fetch records the file's name and raises an error, so the
// calculation stops. The worker reads the name with pob_missing(), downloads the file,
// writes it into the file system and runs the calculation again. A result from a call
// that left a missing name is never used, even if PoB caught the error.

#include <emscripten.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <zlib.h>

#include "lauxlib.h"
#include "lua.h"
#include "lualib.h"

extern int luaopen_utf8(lua_State *L);

static lua_State *L = NULL;
static char *result = NULL;
static int status = 0;
static char missing[1024] = "";

static void set_result(const char *text, size_t len, int ok) {
  free(result);
  result = malloc(len + 1);
  if (result == NULL) {
    status = 1;
    return;
  }
  memcpy(result, text, len);
  result[len] = '\0';
  status = ok ? 0 : 1;
}

static const char *take_error(void) {
  size_t len = 0;
  const char *msg = lua_tolstring(L, -1, &len);
  if (msg == NULL) {
    msg = "(error object is not a string)";
    len = strlen(msg);
  }
  set_result(msg, len, 0);
  lua_pop(L, 1);
  return result;
}

// host_print(text): PoB's and the bridge's console output.
static int l_print(lua_State *L) {
  size_t len = 0;
  const char *text = luaL_optlstring(L, 1, "", &len);
  printf("%.*s\n", (int)len, text);
  return 0;
}

// host_inflate(data) -> string: zlib-inflates data (PoB's Inflate).
static int l_inflate(lua_State *L) {
  size_t len = 0;
  const char *in = luaL_checklstring(L, 1, &len);
  z_stream s;
  memset(&s, 0, sizeof s);
  if (inflateInit(&s) != Z_OK) return luaL_error(L, "inflate: couldn't start");
  luaL_Buffer b;
  luaL_buffinit(L, &b);
  s.next_in = (Bytef *)in;
  s.avail_in = (uInt)len;
  int ret = Z_OK;
  while (ret != Z_STREAM_END) {
    char *out = luaL_prepbuffer(&b);
    s.next_out = (Bytef *)out;
    s.avail_out = LUAL_BUFFERSIZE;
    ret = inflate(&s, Z_NO_FLUSH);
    if (ret != Z_OK && ret != Z_STREAM_END) {
      inflateEnd(&s);
      return luaL_error(L, "inflate: bad data (%d)", ret);
    }
    luaL_addsize(&b, LUAL_BUFFERSIZE - s.avail_out);
    if (ret == Z_OK && s.avail_in == 0 && s.avail_out != 0) {
      inflateEnd(&s);
      return luaL_error(L, "inflate: data ends early");
    }
  }
  inflateEnd(&s);
  luaL_pushresult(&b);
  return 1;
}

// host_deflate(data) -> string: zlib-deflates data (PoB's Deflate, for build codes).
static int l_deflate(lua_State *L) {
  size_t len = 0;
  const char *in = luaL_checklstring(L, 1, &len);
  uLongf out_len = compressBound((uLong)len);
  Bytef *out = malloc(out_len);
  if (out == NULL) return luaL_error(L, "deflate: out of memory");
  int ret = compress2(out, &out_len, (const Bytef *)in, (uLong)len, Z_BEST_COMPRESSION);
  if (ret != Z_OK) {
    free(out);
    return luaL_error(L, "deflate: failed (%d)", ret);
  }
  lua_pushlstring(L, (const char *)out, out_len);
  free(out);
  return 1;
}

// host_fetch(name): a timeless jewel file PoB needs and the file system doesn't have.
// Records the name and stops the calculation; see the note at the top. A name the worker
// has confirmed doesn't exist (listed in the global table host_absent, for the normal end
// of a jewel's .partN files) returns false instead, as the exe's host does.
static int l_fetch(lua_State *L) {
  const char *name = luaL_checkstring(L, 1);
  lua_getglobal(L, "host_absent");
  if (lua_istable(L, -1)) {
    lua_getfield(L, -1, name);
    int absent = lua_toboolean(L, -1);
    lua_pop(L, 2);
    if (absent) {
      lua_pushboolean(L, 0);
      return 1;
    }
  } else {
    lua_pop(L, 1);
  }
  snprintf(missing, sizeof missing, "%s", name);
  return luaL_error(L, "LIONEYE_MISSING_FILE:%s", name);
}

// Starts Lua with the standard libraries, lua-utf8 (PoB requires it), the host
// functions and boot.lua's LuaJIT shims. dir is where PoB's files are in the file
// system. Returns 0, or 1 with the error in pob_result().
EMSCRIPTEN_KEEPALIVE int pob_init(const char *dir, const char *boot_path) {
  if (L != NULL) lua_close(L);
  missing[0] = '\0';
  L = luaL_newstate();
  if (L == NULL) {
    set_result("couldn't create a Lua state", 27, 0);
    return 1;
  }
  luaL_openlibs(L);

  lua_getglobal(L, "package");
  lua_getfield(L, -1, "preload");
  lua_pushcfunction(L, luaopen_utf8);
  lua_setfield(L, -2, "lua-utf8");
  lua_pop(L, 2);

  lua_pushstring(L, dir);
  lua_setglobal(L, "host_dir");
  lua_register(L, "host_print", l_print);
  lua_register(L, "host_inflate", l_inflate);
  lua_register(L, "host_deflate", l_deflate);
  lua_register(L, "host_fetch", l_fetch);

  if (luaL_dofile(L, boot_path) != LUA_OK) {
    take_error();
    return 1;
  }
  set_result("", 0, 1);
  return 0;
}

// Runs a Lua file (pob-host.lua). Returns 0, or 1 with the error in pob_result().
EMSCRIPTEN_KEEPALIVE int pob_dofile(const char *path) {
  missing[0] = '\0';
  if (luaL_dofile(L, path) != LUA_OK) {
    take_error();
    return 1;
  }
  set_result("", 0, 1);
  return 0;
}

// Runs a Lua chunk (tests). Returns 0, or 1 with the error in pob_result().
EMSCRIPTEN_KEEPALIVE int pob_dostring(const char *code) {
  missing[0] = '\0';
  if (luaL_dostring(L, code) != LUA_OK) {
    take_error();
    return 1;
  }
  set_result("", 0, 1);
  return 0;
}

// Calls the global function name with arguments given as JSON, through boot.lua's
// host_call_json. The function's string result (pob-host.lua's functions return JSON)
// is in pob_result(). Returns 0, or 1 with the error in pob_result().
EMSCRIPTEN_KEEPALIVE int pob_call(const char *name, const char *args_json) {
  missing[0] = '\0';
  lua_getglobal(L, "host_call_json");
  lua_pushstring(L, name);
  lua_pushstring(L, args_json);
  if (lua_pcall(L, 2, 1, 0) != LUA_OK) {
    take_error();
    return 1;
  }
  size_t len = 0;
  const char *text = lua_tolstring(L, -1, &len);
  if (text == NULL) {
    lua_pop(L, 1);
    set_result("the function didn't return a string", 35, 0);
    return 1;
  }
  set_result(text, len, 1);
  lua_pop(L, 1);
  return 0;
}

// The last call's result or error text.
EMSCRIPTEN_KEEPALIVE const char *pob_result(void) { return result ? result : ""; }

// The jewel file the last call stopped for, or "" if none.
EMSCRIPTEN_KEEPALIVE const char *pob_missing(void) { return missing; }

// Lua's own memory use in bytes, for the step 1 memory measurements.
EMSCRIPTEN_KEEPALIVE double pob_memory(void) {
  if (L == NULL) return 0;
  return (double)lua_gc(L, LUA_GCCOUNT, 0) * 1024.0 + (double)lua_gc(L, LUA_GCCOUNTB, 0);
}
