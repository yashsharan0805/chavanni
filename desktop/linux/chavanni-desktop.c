/*
 * Chavanni Linux Desktop Launcher
 *
 * Native GTK3 single-instance launcher with dynamically loaded
 * AppIndicator3 / AyatanaAppIndicator3 system tray integration and
 * an automatic compact GTK3 control window fallback when no tray host
 * (StatusNotifierWatcher) is available.
 *
 * Compile-time dependencies: ONLY gtk+-3.0 (pkg-config) and -ldl.
 */

#define _GNU_SOURCE

#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <glib-unix.h>
#include <gtk/gtk.h>
#include <limits.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

/* -------------------------------------------------------------------------
 * Minimal, safe, object-scoped JSON helper (zero external dependencies)
 * ------------------------------------------------------------------------- */

static const char *json_skip_ws(const char *p, const char *end) {
    while (p < end && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) {
        p++;
    }
    return p;
}

static const char *json_skip_string(const char *p, const char *end) {
    if (p >= end || *p != '"') {
        return NULL;
    }
    p++;
    while (p < end) {
        if (*p == '\\') {
            p++;
            if (p >= end) {
                return NULL;
            }
            p++;
        } else if (*p == '"') {
            return p + 1;
        } else {
            p++;
        }
    }
    return NULL;
}

static const char *json_skip_value(const char *p, const char *end) {
    p = json_skip_ws(p, end);
    if (p >= end) {
        return NULL;
    }
    if (*p == '"') {
        return json_skip_string(p, end);
    }
    if (*p == '{' || *p == '[') {
        char open_ch = *p;
        char close_ch = (open_ch == '{') ? '}' : ']';
        int depth = 1;
        p++;
        while (p < end && depth > 0) {
            if (*p == '"') {
                p = json_skip_string(p, end);
                if (!p) {
                    return NULL;
                }
            } else if (*p == open_ch) {
                depth++;
                p++;
            } else if (*p == close_ch) {
                depth--;
                p++;
            } else {
                p++;
            }
        }
        return (depth == 0) ? p : NULL;
    }
    while (p < end && *p != ',' && *p != '}' && *p != ']' &&
           *p != ' ' && *p != '\t' && *p != '\r' && *p != '\n') {
        p++;
    }
    return p;
}

static gchar *json_decode_string(const char *start, const char *end) {
    if (!start || !end || start >= end || *start != '"') {
        return NULL;
    }
    const char *p = start + 1;
    GString *out = g_string_new(NULL);
    while (p < end && *p != '"') {
        if (*p == '\\') {
            p++;
            if (p >= end) {
                g_string_free(out, TRUE);
                return NULL;
            }
            switch (*p) {
                case '"':  g_string_append_c(out, '"');  break;
                case '\\': g_string_append_c(out, '\\'); break;
                case '/':  g_string_append_c(out, '/');  break;
                case 'b':  g_string_append_c(out, '\b'); break;
                case 'f':  g_string_append_c(out, '\f'); break;
                case 'n':  g_string_append_c(out, '\n'); break;
                case 'r':  g_string_append_c(out, '\r'); break;
                case 't':  g_string_append_c(out, '\t'); break;
                case 'u': {
                    if (p + 4 < end) {
                        char hex[5] = { p[1], p[2], p[3], p[4], '\0' };
                        char *ep = NULL;
                        unsigned long cp = strtoul(hex, &ep, 16);
                        if (ep == hex + 4) {
                            g_string_append_unichar(out, (gunichar)cp);
                            p += 4;
                        }
                    }
                    break;
                }
                default:
                    g_string_append_c(out, *p);
                    break;
            }
            p++;
        } else {
            g_string_append_c(out, *p);
            p++;
        }
    }
    return g_string_free(out, FALSE);
}

static gboolean json_find_value(const char *obj_start,
                                const char *obj_end,
                                const char *target_key,
                                const char **val_start_out,
                                const char **val_end_out) {
    if (!obj_start || !obj_end || obj_start >= obj_end) {
        return FALSE;
    }
    const char *p = json_skip_ws(obj_start, obj_end);
    if (p >= obj_end || *p != '{') {
        return FALSE;
    }
    p++;
    while (p < obj_end) {
        p = json_skip_ws(p, obj_end);
        if (p >= obj_end || *p == '}') {
            return FALSE;
        }
        if (*p == ',') {
            p++;
            continue;
        }
        if (*p != '"') {
            return FALSE;
        }
        const char *k_start = p;
        const char *k_end = json_skip_string(p, obj_end);
        if (!k_end) {
            return FALSE;
        }
        p = json_skip_ws(k_end, obj_end);
        if (p >= obj_end || *p != ':') {
            return FALSE;
        }
        p = json_skip_ws(p + 1, obj_end);
        const char *v_start = p;
        const char *v_end = json_skip_value(v_start, obj_end);
        if (!v_end) {
            return FALSE;
        }

        gchar *decoded_key = json_decode_string(k_start, k_end);
        gboolean matched = (decoded_key != NULL && strcmp(decoded_key, target_key) == 0);
        g_free(decoded_key);

        if (matched) {
            *val_start_out = v_start;
            *val_end_out = v_end;
            return TRUE;
        }
        p = v_end;
    }
    return FALSE;
}

static gchar *json_get_string(const char *obj_start, const char *obj_end, const char *key) {
    const char *vs = NULL;
    const char *ve = NULL;
    if (!json_find_value(obj_start, obj_end, key, &vs, &ve)) {
        return NULL;
    }
    if (vs >= ve || *vs != '"') {
        return NULL;
    }
    return json_decode_string(vs, ve);
}

static gboolean json_get_bool(const char *obj_start,
                              const char *obj_end,
                              const char *key,
                              gboolean *out_val) {
    const char *vs = NULL;
    const char *ve = NULL;
    if (!json_find_value(obj_start, obj_end, key, &vs, &ve)) {
        return FALSE;
    }
    size_t len = (size_t)(ve - vs);
    if (len == 4 && strncmp(vs, "true", 4) == 0) {
        *out_val = TRUE;
        return TRUE;
    }
    if (len == 5 && strncmp(vs, "false", 5) == 0) {
        *out_val = FALSE;
        return TRUE;
    }
    return FALSE;
}

static gboolean json_get_int64(const char *obj_start,
                               const char *obj_end,
                               const char *key,
                               gint64 *out_val) {
    const char *vs = NULL;
    const char *ve = NULL;
    if (!json_find_value(obj_start, obj_end, key, &vs, &ve)) {
        return FALSE;
    }
    if (vs >= ve) {
        return FALSE;
    }
    gchar *num = g_strndup(vs, (gsize)(ve - vs));
    char *ep = NULL;
    errno = 0;
    long long v = strtoll(num, &ep, 10);
    gboolean ok = (errno == 0 && ep != num && *ep == '\0');
    g_free(num);
    if (!ok) {
        return FALSE;
    }
    *out_val = (gint64)v;
    return TRUE;
}

static gboolean json_get_object(const char *obj_start,
                                const char *obj_end,
                                const char *key,
                                const char **sub_start_out,
                                const char **sub_end_out) {
    const char *vs = NULL;
    const char *ve = NULL;
    if (!json_find_value(obj_start, obj_end, key, &vs, &ve)) {
        return FALSE;
    }
    if (vs >= ve || *vs != '{') {
        return FALSE;
    }
    *sub_start_out = vs;
    *sub_end_out = ve;
    return TRUE;
}

/* -------------------------------------------------------------------------
 * Dynamic AppIndicator3 / AyatanaAppIndicator3 function pointers
 * ------------------------------------------------------------------------- */

#define AI_CATEGORY_APPLICATION_STATUS 0
#define AI_STATUS_PASSIVE 0
#define AI_STATUS_ACTIVE 1

typedef void *(*ai_new_fn)(const char *id, const char *icon_name, int category);
typedef void (*ai_set_status_fn)(void *indicator, int status);
typedef void (*ai_set_menu_fn)(void *indicator, GtkMenu *menu);
typedef void (*ai_set_icon_full_fn)(void *indicator, const char *icon_name, const char *icon_desc);
typedef void (*ai_set_title_fn)(void *indicator, const char *title);
typedef void (*ai_set_icon_theme_path_fn)(void *indicator, const char *icon_theme_path);

typedef enum {
    STATE_STARTING = 0,
    STATE_RUNNING_OWNED,
    STATE_RUNNING_EXTERNAL,
    STATE_STOPPED,
    STATE_FAILED
} ServerState;

typedef struct {
    GtkApplication *gtk_app;
    gboolean initialized;

    /* Resolved paths */
    gchar *self_exe;
    gchar *bundle_root;
    gchar *python_path;
    gchar *data_dir;
    gchar *config_dir;
    gchar *backups_dir;
    gchar *logs_dir;
    gchar *app_version;

    /* Server lifecycle */
    GPid server_pid;
    guint server_watch_id;
    GIOChannel *status_chan;
    guint status_watch_id;
    GString *status_buf;
    GIOChannel *stderr_chan;
    guint stderr_watch_id;
    GString *stderr_buf;
    pid_t external_server_pid;
    gboolean owns_server;
    gboolean is_starting_server;
    gboolean startup_error_shown;
    gboolean is_quitting;
    guint shutdown_poll_id;
    int shutdown_ticks;
    ServerState server_state;

    /* Background operations */
    gboolean is_backing_up;
    gboolean is_checking_update;
    gchar *pending_release_url;
    gchar *pending_latest_version;
    guint update_startup_timer_id;
    guint update_periodic_timer_id;

    /* Dynamic AppIndicator + D-Bus tray host detection */
    void *ai_dl_handle;
    ai_new_fn ai_new;
    ai_set_status_fn ai_set_status;
    ai_set_menu_fn ai_set_menu;
    ai_set_icon_full_fn ai_set_icon_full;
    ai_set_title_fn ai_set_title;
    ai_set_icon_theme_path_fn ai_set_icon_theme_path;
    void *indicator;

    GDBusConnection *dbus;
    guint dbus_reg_sub_id;
    guint dbus_unreg_sub_id;
    gboolean tray_host_registered;
    gboolean in_tray_mode;

    /* Tray menu widgets */
    GtkWidget *tray_menu;
    GtkWidget *menu_status_item;
    GtkWidget *menu_open_item;
    GtkWidget *menu_start_item;
    GtkWidget *menu_backup_item;
    GtkWidget *menu_autostart_item;
    GtkWidget *menu_update_avail_item;
    GtkWidget *menu_check_updates_item;
    GtkWidget *menu_open_data_item;
    GtkWidget *menu_open_logs_item;
    GtkWidget *menu_quit_item;

    /* Fallback control window widgets */
    GtkWidget *window;
    GtkWidget *win_status_label;
    GtkWidget *win_feedback_label;
    GtkWidget *win_open_btn;
    GtkWidget *win_start_btn;
    GtkWidget *win_backup_btn;
    GtkWidget *win_autostart_check;
    GtkWidget *win_update_avail_btn;
    GtkWidget *win_check_updates_btn;
    GtkWidget *win_open_data_btn;
    GtkWidget *win_open_logs_btn;
    GtkWidget *win_quit_btn;

    gboolean syncing_autostart;
} ChavanniApp;

/* Forward declarations */
static void sync_ui_state(ChavanniApp *app);
static void start_server(ChavanniApp *app, gboolean no_browser);
static void open_chavanni(ChavanniApp *app);
static void begin_graceful_shutdown(ChavanniApp *app);
static void run_update_check(ChavanniApp *app, gboolean force, gboolean user_initiated);
static void update_tray_mode(ChavanniApp *app);
static void open_folder(ChavanniApp *app, const gchar *path);

/* -------------------------------------------------------------------------
 * Utilities: Python environment, URL validation, dialogs, folder/URL open
 * ------------------------------------------------------------------------- */

static gchar **build_python_envp(void) {
    gchar **envp = g_get_environ();
    envp = g_environ_setenv(envp, "PYTHONDONTWRITEBYTECODE", "1", TRUE);
    envp = g_environ_unsetenv(envp, "PYTHONPATH");
    envp = g_environ_unsetenv(envp, "PYTHONHOME");
    envp = g_environ_unsetenv(envp, "VIRTUAL_ENV");
    return envp;
}

static gboolean is_valid_release_url(const gchar *url) {
    static const char *prefix = "https://github.com/shantanugoel/chavanni/releases/tag/v";
    if (!url || !g_str_has_prefix(url, prefix)) {
        return FALSE;
    }
    if (strlen(url) <= strlen(prefix)) {
        return FALSE;
    }
    for (const char *p = url; *p != '\0'; p++) {
        if ((unsigned char)*p <= 0x20 || *p == '"' || *p == '\'' || *p == '<' || *p == '>') {
            return FALSE;
        }
    }
    return TRUE;
}

static void spawn_xdg_open(const gchar *target) {
    if (!target || target[0] == '\0') {
        return;
    }
    gchar *argv[] = { "xdg-open", (gchar *)target, NULL };
    g_spawn_async(NULL, argv, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, NULL);
}

static void open_folder(ChavanniApp *app, const gchar *path) {
    (void)app;
    if (!path || path[0] == '\0') {
        return;
    }
    g_mkdir_with_parents(path, 0700);
    spawn_xdg_open(path);
}

static void open_url(ChavanniApp *app, const gchar *url) {
    if (!url || url[0] == '\0') {
        return;
    }
    GtkWindow *parent = (app->window && gtk_widget_get_visible(app->window))
                            ? GTK_WINDOW(app->window)
                            : NULL;
    GError *err = NULL;
    if (!gtk_show_uri_on_window(parent, url, GDK_CURRENT_TIME, &err)) {
        g_clear_error(&err);
        spawn_xdg_open(url);
    }
}

typedef struct {
    ChavanniApp *app;
    gchar *download_url;
} DialogActionData;

static void on_message_dialog_response(GtkDialog *dialog, gint response_id, gpointer user_data) {
    DialogActionData *data = (DialogActionData *)user_data;
    if (response_id == 1001 && data && data->app) {
        open_folder(data->app, data->app->logs_dir);
    } else if (response_id == 1002 && data && data->app && data->download_url) {
        open_url(data->app, data->download_url);
    } else if (response_id == 1003 && data && data->app) {
        start_server(data->app, FALSE);
    }
    gtk_widget_destroy(GTK_WIDGET(dialog));
    if (data) {
        g_free(data->download_url);
        g_free(data);
    }
}

static void show_nonblocking_dialog(ChavanniApp *app,
                                    GtkMessageType msg_type,
                                    const gchar *title,
                                    const gchar *body,
                                    gboolean offer_open_logs,
                                    const gchar *download_url) {
    GtkWindow *parent = (app->window && gtk_widget_get_visible(app->window))
                            ? GTK_WINDOW(app->window)
                            : NULL;
    GtkWidget *dialog = gtk_message_dialog_new(
        parent,
        GTK_DIALOG_DESTROY_WITH_PARENT,
        msg_type,
        GTK_BUTTONS_NONE,
        "%s",
        title
    );
    if (body && body[0] != '\0') {
        gtk_message_dialog_format_secondary_text(GTK_MESSAGE_DIALOG(dialog), "%s", body);
    }
    if (offer_open_logs) {
        gtk_dialog_add_button(GTK_DIALOG(dialog), "Open Logs", 1001);
    }
    if (download_url && download_url[0] != '\0') {
        gtk_dialog_add_button(GTK_DIALOG(dialog), "Download…", 1002);
    }
    gtk_dialog_add_button(GTK_DIALOG(dialog), "OK", GTK_RESPONSE_OK);

    DialogActionData *data = g_new0(DialogActionData, 1);
    data->app = app;
    data->download_url = g_strdup(download_url);

    g_signal_connect(dialog, "response", G_CALLBACK(on_message_dialog_response), data);
    gtk_window_set_title(GTK_WINDOW(dialog), "Chavanni");
    gtk_widget_show_all(dialog);
}

static void show_startup_error_dialog(ChavanniApp *app, const gchar *body) {
    GtkWindow *parent = (app->window && gtk_widget_get_visible(app->window))
                            ? GTK_WINDOW(app->window)
                            : NULL;
    GtkWidget *dialog = gtk_message_dialog_new(
        parent,
        GTK_DIALOG_DESTROY_WITH_PARENT,
        GTK_MESSAGE_ERROR,
        GTK_BUTTONS_NONE,
        "%s",
        "Chavanni could not start"
    );
    if (body && body[0] != '\0') {
        gtk_message_dialog_format_secondary_text(GTK_MESSAGE_DIALOG(dialog), "%s", body);
    }
    gtk_dialog_add_button(GTK_DIALOG(dialog), "Retry", 1003);
    gtk_dialog_add_button(GTK_DIALOG(dialog), "Open Logs", 1001);
    gtk_dialog_add_button(GTK_DIALOG(dialog), "OK", GTK_RESPONSE_OK);

    DialogActionData *data = g_new0(DialogActionData, 1);
    data->app = app;
    data->download_url = NULL;

    g_signal_connect(dialog, "response", G_CALLBACK(on_message_dialog_response), data);
    gtk_window_set_title(GTK_WINDOW(dialog), "Chavanni");
    gtk_widget_show_all(dialog);
}

/* -------------------------------------------------------------------------
 * Generic async Python helper runner (zero main-loop blocking)
 * ------------------------------------------------------------------------- */

typedef void (*AsyncHelperCallback)(ChavanniApp *app,
                                    gint exit_code,
                                    const gchar *stdout_str,
                                    const gchar *stderr_str,
                                    gpointer user_data);

typedef struct {
    ChavanniApp *app;
    GPid pid;
    GIOChannel *out_chan;
    GIOChannel *err_chan;
    guint out_watch_id;
    guint err_watch_id;
    guint child_watch_id;
    GString *out_buf;
    GString *err_buf;
    gboolean out_eof;
    gboolean err_eof;
    gboolean child_exited;
    gint exit_code;
    AsyncHelperCallback callback;
    gpointer user_data;
} AsyncHelperTask;

static void async_helper_maybe_finish(AsyncHelperTask *task) {
    if (!task->child_exited || !task->out_eof || !task->err_eof) {
        return;
    }
    if (task->callback) {
        task->callback(task->app, task->exit_code, task->out_buf->str, task->err_buf->str, task->user_data);
    }
    if (task->out_chan) {
        g_io_channel_unref(task->out_chan);
    }
    if (task->err_chan) {
        g_io_channel_unref(task->err_chan);
    }
    g_string_free(task->out_buf, TRUE);
    g_string_free(task->err_buf, TRUE);
    g_free(task);
}

static gboolean async_helper_drain_fd(GIOChannel *chan, GString *buf) {
    char tmp[4096];
    int fd = g_io_channel_unix_get_fd(chan);
    for (;;) {
        ssize_t n = read(fd, tmp, sizeof(tmp));
        if (n > 0) {
            g_string_append_len(buf, tmp, n);
        } else if (n == 0) {
            return TRUE; /* EOF */
        } else {
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                return FALSE;
            }
            if (errno == EINTR) {
                continue;
            }
            return TRUE;
        }
    }
}

static gboolean on_async_helper_out(GIOChannel *chan, GIOCondition cond, gpointer user_data) {
    AsyncHelperTask *task = (AsyncHelperTask *)user_data;
    gboolean eof = FALSE;
    if (cond & G_IO_IN) {
        eof = async_helper_drain_fd(chan, task->out_buf);
    }
    if (cond & (G_IO_HUP | G_IO_ERR | G_IO_NVAL)) {
        async_helper_drain_fd(chan, task->out_buf);
        eof = TRUE;
    }
    if (eof) {
        task->out_watch_id = 0;
        task->out_eof = TRUE;
        async_helper_maybe_finish(task);
        return G_SOURCE_REMOVE;
    }
    return G_SOURCE_CONTINUE;
}

static gboolean on_async_helper_err(GIOChannel *chan, GIOCondition cond, gpointer user_data) {
    AsyncHelperTask *task = (AsyncHelperTask *)user_data;
    gboolean eof = FALSE;
    if (cond & G_IO_IN) {
        eof = async_helper_drain_fd(chan, task->err_buf);
    }
    if (cond & (G_IO_HUP | G_IO_ERR | G_IO_NVAL)) {
        async_helper_drain_fd(chan, task->err_buf);
        eof = TRUE;
    }
    if (eof) {
        task->err_watch_id = 0;
        task->err_eof = TRUE;
        async_helper_maybe_finish(task);
        return G_SOURCE_REMOVE;
    }
    return G_SOURCE_CONTINUE;
}

static void on_async_helper_exit(GPid pid, gint wait_status, gpointer user_data) {
    AsyncHelperTask *task = (AsyncHelperTask *)user_data;
    g_spawn_close_pid(pid);
    task->child_watch_id = 0;
    task->child_exited = TRUE;
    GError *err = NULL;
    if (g_spawn_check_wait_status(wait_status, &err)) {
        task->exit_code = 0;
    } else {
        task->exit_code = (err && err->domain == G_SPAWN_EXIT_ERROR) ? err->code : 1;
        g_clear_error(&err);
    }
    async_helper_maybe_finish(task);
}

static void run_python_async(ChavanniApp *app,
                             const gchar *const *extra_args,
                             AsyncHelperCallback callback,
                             gpointer user_data) {
    GPtrArray *argv = g_ptr_array_new();
    g_ptr_array_add(argv, (gpointer)app->python_path);
    g_ptr_array_add(argv, (gpointer)"-I");
    g_ptr_array_add(argv, (gpointer)"-B");
    g_ptr_array_add(argv, (gpointer)"-m");
    g_ptr_array_add(argv, (gpointer)"chavanni");
    if (extra_args) {
        for (size_t i = 0; extra_args[i] != NULL; i++) {
            g_ptr_array_add(argv, (gpointer)extra_args[i]);
        }
    }
    g_ptr_array_add(argv, NULL);

    gchar **envp = build_python_envp();
    GPid pid = 0;
    gint out_fd = -1;
    gint err_fd = -1;
    GError *err = NULL;

    gboolean ok = g_spawn_async_with_pipes(
        NULL,
        (gchar **)argv->pdata,
        envp,
        G_SPAWN_DO_NOT_REAP_CHILD,
        NULL,
        NULL,
        &pid,
        NULL,
        &out_fd,
        &err_fd,
        &err
    );

    g_strfreev(envp);
    g_ptr_array_free(argv, TRUE);

    if (!ok) {
        gchar *msg = err ? g_strdup(err->message) : g_strdup("Failed to spawn Python runtime");
        g_clear_error(&err);
        if (callback) {
            callback(app, -1, "", msg, user_data);
        }
        g_free(msg);
        return;
    }

    fcntl(out_fd, F_SETFL, fcntl(out_fd, F_GETFL, 0) | O_NONBLOCK);
    fcntl(err_fd, F_SETFL, fcntl(err_fd, F_GETFL, 0) | O_NONBLOCK);

    AsyncHelperTask *task = g_new0(AsyncHelperTask, 1);
    task->app = app;
    task->pid = pid;
    task->out_buf = g_string_new(NULL);
    task->err_buf = g_string_new(NULL);
    task->callback = callback;
    task->user_data = user_data;

    task->out_chan = g_io_channel_unix_new(out_fd);
    g_io_channel_set_encoding(task->out_chan, NULL, NULL);
    g_io_channel_set_buffered(task->out_chan, FALSE);
    g_io_channel_set_close_on_unref(task->out_chan, TRUE);

    task->err_chan = g_io_channel_unix_new(err_fd);
    g_io_channel_set_encoding(task->err_chan, NULL, NULL);
    g_io_channel_set_buffered(task->err_chan, FALSE);
    g_io_channel_set_close_on_unref(task->err_chan, TRUE);

    task->out_watch_id = g_io_add_watch(
        task->out_chan, G_IO_IN | G_IO_HUP | G_IO_ERR | G_IO_NVAL, on_async_helper_out, task);
    task->err_watch_id = g_io_add_watch(
        task->err_chan, G_IO_IN | G_IO_HUP | G_IO_ERR | G_IO_NVAL, on_async_helper_err, task);
    task->child_watch_id = g_child_watch_add(pid, on_async_helper_exit, task);
}

/* -------------------------------------------------------------------------
 * Path resolution (self exe, bundled Python, desktop-helper paths)
 * ------------------------------------------------------------------------- */

static void resolve_paths(ChavanniApp *app) {
    char exe_buf[PATH_MAX];
    ssize_t len = readlink("/proc/self/exe", exe_buf, sizeof(exe_buf) - 1);
    if (len > 0) {
        exe_buf[len] = '\0';
        app->self_exe = g_strdup(exe_buf);
    } else {
        app->self_exe = g_strdup("/opt/chavanni/bin/chavanni-desktop");
    }

    gchar *bin_dir = g_path_get_dirname(app->self_exe);
    app->bundle_root = g_path_get_dirname(bin_dir);
    g_free(bin_dir);

    app->python_path = g_build_filename(app->bundle_root, "python", "bin", "python3.12", NULL);

    const gchar *home = g_get_home_dir();
    app->data_dir = g_build_filename(home, ".local", "share", "chavanni", NULL);
    app->config_dir = g_build_filename(home, ".config", "chavanni", NULL);
    app->backups_dir = g_build_filename(app->data_dir, "backups", NULL);
    app->logs_dir = g_build_filename(app->data_dir, "logs", NULL);
    app->app_version = g_strdup("0.0.0");

    /* Query bundled Python so CHAVANNI_DATA_DIR / CHAVANNI_CONFIG_DIR overrides are honored */
    gchar *argv[] = {
        app->python_path, "-I", "-B", "-m", "chavanni", "desktop-helper", "paths", NULL
    };
    gchar **envp = build_python_envp();
    gchar *stdout_buf = NULL;
    gchar *stderr_buf = NULL;
    gint wait_status = 0;
    GError *err = NULL;

    gboolean ok = g_spawn_sync(
        NULL, argv, envp, G_SPAWN_DEFAULT, NULL, NULL,
        &stdout_buf, &stderr_buf, &wait_status, &err
    );
    g_strfreev(envp);

    if (ok && g_spawn_check_wait_status(wait_status, NULL) && stdout_buf) {
        const char *end = stdout_buf + strlen(stdout_buf);
        gchar *v = NULL;
        if ((v = json_get_string(stdout_buf, end, "data_dir")) != NULL) {
            g_free(app->data_dir);
            app->data_dir = v;
        }
        if ((v = json_get_string(stdout_buf, end, "config_dir")) != NULL) {
            g_free(app->config_dir);
            app->config_dir = v;
        }
        if ((v = json_get_string(stdout_buf, end, "backups_dir")) != NULL) {
            g_free(app->backups_dir);
            app->backups_dir = v;
        }
        if ((v = json_get_string(stdout_buf, end, "logs_dir")) != NULL) {
            g_free(app->logs_dir);
            app->logs_dir = v;
        }
        if ((v = json_get_string(stdout_buf, end, "version")) != NULL && v[0] != '\0') {
            g_free(app->app_version);
            app->app_version = v;
        } else {
            g_free(v);
        }
    }

    g_clear_error(&err);
    g_free(stdout_buf);
    g_free(stderr_buf);
}

/* -------------------------------------------------------------------------
 * Autostart (~/.config/autostart/chavanni.desktop)
 * ------------------------------------------------------------------------- */

static gchar *get_autostart_desktop_path(void) {
    const gchar *xdg_cfg = g_get_user_config_dir();
    return g_build_filename(xdg_cfg, "autostart", "chavanni.desktop", NULL);
}

static gboolean is_autostart_enabled(void) {
    gchar *path = get_autostart_desktop_path();
    gboolean exists = g_file_test(path, G_FILE_TEST_EXISTS);
    g_free(path);
    return exists;
}

static gchar *xdg_escape_string_value(const gchar *raw) {
    GString *out = g_string_new(NULL);
    for (const char *p = raw ? raw : ""; *p != '\0'; p++) {
        switch (*p) {
            case '\\': g_string_append(out, "\\\\"); break;
            case '\n': g_string_append(out, "\\n");  break;
            case '\r': g_string_append(out, "\\r");  break;
            case '\t': g_string_append(out, "\\t");  break;
            default:   g_string_append_c(out, *p);   break;
        }
    }
    return g_string_free(out, FALSE);
}

static gchar *xdg_quote_exec_arg(const gchar *raw) {
    /* XDG Desktop Entry spec: quote Exec argument and escape \, ", `, $, and % */
    GString *out = g_string_new("\"");
    for (const char *p = raw ? raw : ""; *p != '\0'; p++) {
        switch (*p) {
            case '\\': g_string_append(out, "\\\\\\\\"); break;
            case '"':  g_string_append(out, "\\\\\"");   break;
            case '`':  g_string_append(out, "\\\\`");    break;
            case '$':  g_string_append(out, "\\\\$");    break;
            case '%':  g_string_append(out, "%%");       break;
            case '\n': g_string_append(out, "\\n");      break;
            case '\r': g_string_append(out, "\\r");      break;
            case '\t': g_string_append(out, "\\t");      break;
            default:   g_string_append_c(out, *p);       break;
        }
    }
    g_string_append_c(out, '"');
    return g_string_free(out, FALSE);
}

static gboolean set_autostart_enabled(ChavanniApp *app, gboolean enable, GError **err_out) {
    gchar *path = get_autostart_desktop_path();
    gboolean ok = TRUE;
    if (enable) {
        gchar *dir = g_path_get_dirname(path);
        g_mkdir_with_parents(dir, 0755);
        g_free(dir);

        gchar *try_exec = xdg_escape_string_value(app->self_exe);
        gchar *exec_arg = xdg_quote_exec_arg(app->self_exe);
        gchar *content = g_strdup_printf(
            "[Desktop Entry]\n"
            "Type=Application\n"
            "Version=1.0\n"
            "Name=Chavanni\n"
            "Comment=Local-first Indian stocks and mutual funds portfolio and tax workbench\n"
            "TryExec=%s\n"
            "Exec=%s --no-browser\n"
            "Icon=chavanni\n"
            "Terminal=false\n"
            "X-GNOME-Autostart-enabled=true\n",
            try_exec,
            exec_arg
        );
        g_free(try_exec);
        g_free(exec_arg);
        ok = g_file_set_contents(path, content, -1, err_out);
        g_free(content);
    } else {
        if (unlink(path) != 0 && errno != ENOENT) {
            g_set_error(err_out, G_FILE_ERROR, g_file_error_from_errno(errno),
                        "Could not remove %s: %s", path, g_strerror(errno));
            ok = FALSE;
        }
    }
    g_free(path);
    return ok;
}

static void sync_autostart_widgets(ChavanniApp *app) {
    gboolean enabled = is_autostart_enabled();
    app->syncing_autostart = TRUE;
    if (app->menu_autostart_item) {
        gtk_check_menu_item_set_active(GTK_CHECK_MENU_ITEM(app->menu_autostart_item), enabled);
    }
    if (app->win_autostart_check) {
        gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->win_autostart_check), enabled);
    }
    app->syncing_autostart = FALSE;
}

static void handle_autostart_toggle(ChavanniApp *app, gboolean want_enabled) {
    if (app->syncing_autostart) {
        return;
    }
    GError *err = NULL;
    if (!set_autostart_enabled(app, want_enabled, &err)) {
        show_nonblocking_dialog(
            app,
            GTK_MESSAGE_ERROR,
            "Could not update Start at login",
            err ? err->message : "Unable to write autostart entry.",
            FALSE,
            NULL
        );
        g_clear_error(&err);
    }
    sync_autostart_widgets(app);
}

/* -------------------------------------------------------------------------
 * Server lifecycle & asynchronous --status-fd NDJSON handling
 * ------------------------------------------------------------------------- */

static void handle_status_line(ChavanniApp *app, const char *line, size_t len) {
    const char *end = line + len;
    gchar *event = json_get_string(line, end, "event");
    if (!event) {
        return;
    }

    if (strcmp(event, "starting") == 0) {
        gchar *ver = json_get_string(line, end, "version");
        if (ver && ver[0] != '\0') {
            g_free(app->app_version);
            app->app_version = ver;
        } else {
            g_free(ver);
        }
        app->server_state = STATE_STARTING;
        sync_ui_state(app);
    } else if (strcmp(event, "ready") == 0) {
        app->owns_server = TRUE;
        app->is_starting_server = FALSE;
        app->external_server_pid = 0;
        app->server_state = STATE_RUNNING_OWNED;
        sync_ui_state(app);
    } else if (strcmp(event, "reopened") == 0) {
        app->owns_server = FALSE;
        app->is_starting_server = FALSE;
        gint64 ext_pid = 0;
        app->external_server_pid = json_get_int64(line, end, "pid", &ext_pid) ? (pid_t)ext_pid : 0;
        app->server_state = STATE_RUNNING_EXTERNAL;
        sync_ui_state(app);
    } else if (strcmp(event, "browser_error") == 0) {
        gchar *msg = json_get_string(line, end, "message");
        show_nonblocking_dialog(
            app,
            GTK_MESSAGE_WARNING,
            "Could not open browser",
            (msg && msg[0] != '\0') ? msg : "Could not open your browser automatically.",
            TRUE,
            NULL
        );
        g_free(msg);
    } else if (strcmp(event, "error") == 0) {
        app->owns_server = FALSE;
        app->is_starting_server = FALSE;
        app->server_state = STATE_FAILED;
        gchar *msg = json_get_string(line, end, "message");
        sync_ui_state(app);
        if (!app->startup_error_shown) {
            app->startup_error_shown = TRUE;
            show_startup_error_dialog(
                app,
                (msg && msg[0] != '\0') ? msg : "Chavanni could not start. Check the logs folder for details."
            );
        }
        g_free(msg);
    }

    g_free(event);
}

static gboolean on_status_pipe_io(GIOChannel *chan, GIOCondition cond, gpointer user_data) {
    ChavanniApp *app = (ChavanniApp *)user_data;
    int fd = g_io_channel_unix_get_fd(chan);
    char buf[4096];
    gboolean eof = FALSE;

    if (cond & G_IO_IN) {
        for (;;) {
            ssize_t n = read(fd, buf, sizeof(buf));
            if (n > 0) {
                g_string_append_len(app->status_buf, buf, n);
            } else if (n == 0) {
                eof = TRUE;
                break;
            } else {
                if (errno == EAGAIN || errno == EWOULDBLOCK) {
                    break;
                }
                if (errno == EINTR) {
                    continue;
                }
                eof = TRUE;
                break;
            }
        }
    }

    if (cond & (G_IO_HUP | G_IO_ERR | G_IO_NVAL)) {
        eof = TRUE;
    }

    /* Process complete NDJSON lines */
    char *nl = NULL;
    while ((nl = strchr(app->status_buf->str, '\n')) != NULL) {
        size_t line_len = (size_t)(nl - app->status_buf->str);
        if (line_len > 0) {
            handle_status_line(app, app->status_buf->str, line_len);
        }
        g_string_erase(app->status_buf, 0, (gssize)(line_len + 1));
    }

    if (eof) {
        if (app->status_buf->len > 0) {
            handle_status_line(app, app->status_buf->str, app->status_buf->len);
            g_string_truncate(app->status_buf, 0);
        }
        app->status_watch_id = 0;
        if (app->status_chan) {
            g_io_channel_unref(app->status_chan);
            app->status_chan = NULL;
        }
        return G_SOURCE_REMOVE;
    }

    return G_SOURCE_CONTINUE;
}

static void drain_server_stderr_fd(ChavanniApp *app) {
    if (!app->stderr_chan) {
        return;
    }
    int fd = g_io_channel_unix_get_fd(app->stderr_chan);
    char buf[4096];
    const gsize max_bytes = 65536;
    for (;;) {
        ssize_t n = read(fd, buf, sizeof(buf));
        if (n > 0) {
            if (app->stderr_buf->len < max_bytes) {
                gsize rem = max_bytes - app->stderr_buf->len;
                g_string_append_len(app->stderr_buf, buf, (gssize)((gsize)n < rem ? (gsize)n : rem));
            }
        } else if (n == 0) {
            break;
        } else {
            if (errno == EINTR) {
                continue;
            }
            break;
        }
    }
}

static gboolean on_server_stderr_io(GIOChannel *chan, GIOCondition cond, gpointer user_data) {
    ChavanniApp *app = (ChavanniApp *)user_data;
    int fd = g_io_channel_unix_get_fd(chan);
    char buf[4096];
    const gsize max_bytes = 65536;
    gboolean eof = FALSE;

    if (cond & G_IO_IN) {
        for (;;) {
            ssize_t n = read(fd, buf, sizeof(buf));
            if (n > 0) {
                if (app->stderr_buf->len < max_bytes) {
                    gsize rem = max_bytes - app->stderr_buf->len;
                    g_string_append_len(
                        app->stderr_buf, buf, (gssize)((gsize)n < rem ? (gsize)n : rem));
                }
            } else if (n == 0) {
                eof = TRUE;
                break;
            } else {
                if (errno == EAGAIN || errno == EWOULDBLOCK) {
                    break;
                }
                if (errno == EINTR) {
                    continue;
                }
                eof = TRUE;
                break;
            }
        }
    }

    if (cond & (G_IO_HUP | G_IO_ERR | G_IO_NVAL)) {
        drain_server_stderr_fd(app);
        eof = TRUE;
    }

    if (eof) {
        app->stderr_watch_id = 0;
        if (app->stderr_chan) {
            g_io_channel_unref(app->stderr_chan);
            app->stderr_chan = NULL;
        }
        return G_SOURCE_REMOVE;
    }
    return G_SOURCE_CONTINUE;
}

static void drain_status_pipe(ChavanniApp *app) {
    if (!app->status_chan) {
        return;
    }
    int fd = g_io_channel_unix_get_fd(app->status_chan);
    char buf[4096];
    for (;;) {
        ssize_t n = read(fd, buf, sizeof(buf));
        if (n > 0) {
            g_string_append_len(app->status_buf, buf, n);
        } else if (n == 0) {
            break;
        } else {
            if (errno == EINTR) {
                continue;
            }
            break;
        }
    }
    char *nl = NULL;
    while ((nl = strchr(app->status_buf->str, '\n')) != NULL) {
        size_t line_len = (size_t)(nl - app->status_buf->str);
        if (line_len > 0) {
            handle_status_line(app, app->status_buf->str, line_len);
        }
        g_string_erase(app->status_buf, 0, (gssize)(line_len + 1));
    }
    if (app->status_buf->len > 0) {
        handle_status_line(app, app->status_buf->str, app->status_buf->len);
        g_string_truncate(app->status_buf, 0);
    }
}

static void on_server_child_exit(GPid pid, gint wait_status, gpointer user_data) {
    (void)wait_status;
    ChavanniApp *app = (ChavanniApp *)user_data;
    g_spawn_close_pid(pid);

    if (app->server_pid == pid) {
        app->server_pid = 0;
    }
    app->server_watch_id = 0;

    drain_status_pipe(app);

    gboolean was_owned = app->owns_server;
    gboolean was_starting = app->is_starting_server;
    gboolean had_error = app->startup_error_shown;
    app->owns_server = FALSE;
    app->is_starting_server = FALSE;

    if (app->is_quitting) {
        if (app->shutdown_poll_id) {
            g_source_remove(app->shutdown_poll_id);
            app->shutdown_poll_id = 0;
        }
        g_application_quit(G_APPLICATION(app->gtk_app));
        return;
    }

    if (was_starting && !had_error) {
        drain_server_stderr_fd(app);
        app->server_state = STATE_FAILED;
        app->startup_error_shown = TRUE;
        sync_ui_state(app);
        gchar *trimmed = g_strstrip(g_strdup(app->stderr_buf ? app->stderr_buf->str : ""));
        show_startup_error_dialog(
            app,
            trimmed[0] ? trimmed : "Chavanni exited unexpectedly during startup. Check the logs folder for details."
        );
        g_free(trimmed);
        return;
    }

    if (was_owned) {
        app->server_state = STATE_STOPPED;
        sync_ui_state(app);
    }
}

typedef struct {
    int write_fd;
} ChildSetupData;

static void server_child_setup(gpointer user_data) {
    ChildSetupData *d = (ChildSetupData *)user_data;
    if (d && d->write_fd >= 0) {
        /* Ensure the status-fd pipe write end is inherited across exec */
        int flags = fcntl(d->write_fd, F_GETFD);
        if (flags >= 0) {
            fcntl(d->write_fd, F_SETFD, flags & ~FD_CLOEXEC);
        }
    }
}

static void start_server(ChavanniApp *app, gboolean no_browser) {
    if (app->server_pid > 0) {
        return;
    }

    app->server_state = STATE_STARTING;
    app->owns_server = FALSE;
    app->is_starting_server = TRUE;
    app->startup_error_shown = FALSE;
    app->external_server_pid = 0;
    sync_ui_state(app);

    g_mkdir_with_parents(app->logs_dir, 0700);
    gchar *log_file = g_build_filename(app->logs_dir, "desktop.log", NULL);

    int fds[2] = { -1, -1 };
    if (pipe(fds) != 0) {
        g_free(log_file);
        app->is_starting_server = FALSE;
        app->server_state = STATE_FAILED;
        sync_ui_state(app);
        show_startup_error_dialog(
            app,
            "Could not create status pipe for the Chavanni server."
        );
        return;
    }

    int read_fd = fds[0];
    int write_fd = fds[1];
    fcntl(read_fd, F_SETFD, FD_CLOEXEC);
    fcntl(read_fd, F_SETFL, fcntl(read_fd, F_GETFL, 0) | O_NONBLOCK);
    fcntl(write_fd, F_SETFD, 0);

    gchar *fd_str = g_strdup_printf("%d", write_fd);

    GPtrArray *argv = g_ptr_array_new();
    g_ptr_array_add(argv, (gpointer)app->python_path);
    g_ptr_array_add(argv, (gpointer)"-I");
    g_ptr_array_add(argv, (gpointer)"-B");
    g_ptr_array_add(argv, (gpointer)"-m");
    g_ptr_array_add(argv, (gpointer)"chavanni");
    g_ptr_array_add(argv, (gpointer)"start");
    g_ptr_array_add(argv, (gpointer)"--log-file");
    g_ptr_array_add(argv, (gpointer)log_file);
    g_ptr_array_add(argv, (gpointer)"--status-fd");
    g_ptr_array_add(argv, (gpointer)fd_str);
    if (no_browser) {
        g_ptr_array_add(argv, (gpointer)"--no-browser");
    }
    g_ptr_array_add(argv, NULL);

    gchar **envp = build_python_envp();
    ChildSetupData setup_data = { .write_fd = write_fd };
    GError *err = NULL;
    GPid pid = 0;
    gint stderr_fd = -1;

    gboolean ok = g_spawn_async_with_pipes(
        NULL,
        (gchar **)argv->pdata,
        envp,
        G_SPAWN_DO_NOT_REAP_CHILD |
            G_SPAWN_LEAVE_DESCRIPTORS_OPEN |
            G_SPAWN_STDOUT_TO_DEV_NULL,
        server_child_setup,
        &setup_data,
        &pid,
        NULL,
        NULL,
        &stderr_fd,
        &err
    );

    g_strfreev(envp);
    g_ptr_array_free(argv, TRUE);
    g_free(fd_str);
    g_free(log_file);

    /* Close write end in parent so EOF fires when child closes it or exits */
    close(write_fd);

    if (!ok) {
        close(read_fd);
        if (stderr_fd >= 0) {
            close(stderr_fd);
        }
        app->is_starting_server = FALSE;
        app->server_state = STATE_FAILED;
        sync_ui_state(app);
        show_startup_error_dialog(
            app,
            err ? err->message : "Could not launch Chavanni Python runtime."
        );
        g_clear_error(&err);
        return;
    }

    app->server_pid = pid;
    app->server_watch_id = g_child_watch_add(pid, on_server_child_exit, app);

    if (app->status_watch_id) {
        g_source_remove(app->status_watch_id);
        app->status_watch_id = 0;
    }
    if (app->status_chan) {
        g_io_channel_unref(app->status_chan);
        app->status_chan = NULL;
    }
    g_string_truncate(app->status_buf, 0);

    app->status_chan = g_io_channel_unix_new(read_fd);
    g_io_channel_set_encoding(app->status_chan, NULL, NULL);
    g_io_channel_set_buffered(app->status_chan, FALSE);
    g_io_channel_set_close_on_unref(app->status_chan, TRUE);
    app->status_watch_id = g_io_add_watch(
        app->status_chan, G_IO_IN | G_IO_HUP | G_IO_ERR | G_IO_NVAL, on_status_pipe_io, app);

    if (app->stderr_watch_id) {
        g_source_remove(app->stderr_watch_id);
        app->stderr_watch_id = 0;
    }
    if (app->stderr_chan) {
        g_io_channel_unref(app->stderr_chan);
        app->stderr_chan = NULL;
    }
    g_string_truncate(app->stderr_buf, 0);

    if (stderr_fd >= 0) {
        fcntl(stderr_fd, F_SETFD, FD_CLOEXEC);
        fcntl(stderr_fd, F_SETFL, fcntl(stderr_fd, F_GETFL, 0) | O_NONBLOCK);
        app->stderr_chan = g_io_channel_unix_new(stderr_fd);
        g_io_channel_set_encoding(app->stderr_chan, NULL, NULL);
        g_io_channel_set_buffered(app->stderr_chan, FALSE);
        g_io_channel_set_close_on_unref(app->stderr_chan, TRUE);
        app->stderr_watch_id = g_io_add_watch(
            app->stderr_chan, G_IO_IN | G_IO_HUP | G_IO_ERR | G_IO_NVAL, on_server_stderr_io, app);
    }
}

/* -------------------------------------------------------------------------
 * Actions: Open Chavanni, Backup, Check for Updates, Quit
 * ------------------------------------------------------------------------- */

static gboolean is_process_alive(pid_t pid) {
    if (pid <= 0) {
        return FALSE;
    }
    if (kill(pid, 0) == 0) {
        return TRUE;
    }
    return errno == EPERM;
}

static void on_open_chavanni_done(ChavanniApp *app,
                                  gint exit_code,
                                  const gchar *stdout_str,
                                  const gchar *stderr_str,
                                  gpointer user_data) {
    (void)stdout_str;
    (void)user_data;
    if (exit_code != 0) {
        gchar *trimmed = g_strstrip(g_strdup(stderr_str ? stderr_str : ""));
        gchar *lower = g_ascii_strdown(trimmed, -1);
        gboolean not_running = (strstr(lower, "not running") != NULL);
        g_free(lower);
        gboolean no_owned_alive = (!app->owns_server || !is_process_alive((pid_t)app->server_pid));
        if (not_running || (no_owned_alive && !is_process_alive(app->external_server_pid))) {
            g_free(trimmed);
            app->external_server_pid = 0;
            start_server(app, FALSE);
            return;
        }
        show_nonblocking_dialog(
            app,
            GTK_MESSAGE_WARNING,
            "Could not open Chavanni",
            trimmed[0] ? trimmed : "Could not open Chavanni in your browser.",
            TRUE,
            NULL
        );
        g_free(trimmed);
    }
}

static void open_chavanni(ChavanniApp *app) {
    if (app->server_state == STATE_STOPPED || app->server_state == STATE_FAILED) {
        start_server(app, FALSE);
        return;
    }
    if (app->server_state == STATE_STARTING) {
        return;
    }
    if (app->server_state == STATE_RUNNING_EXTERNAL && !is_process_alive(app->external_server_pid)) {
        app->external_server_pid = 0;
        start_server(app, FALSE);
        return;
    }
    const gchar *args[] = { "start", "--reopen-only", NULL };
    run_python_async(app, args, on_open_chavanni_done, NULL);
}

static void set_feedback_text(ChavanniApp *app, const gchar *text) {
    if (!app->win_feedback_label) {
        return;
    }
    if (text && text[0] != '\0') {
        gtk_label_set_text(GTK_LABEL(app->win_feedback_label), text);
        gtk_widget_show(app->win_feedback_label);
    } else {
        gtk_label_set_text(GTK_LABEL(app->win_feedback_label), "");
        gtk_widget_hide(app->win_feedback_label);
    }
}

static void on_backup_done(ChavanniApp *app,
                           gint exit_code,
                           const gchar *stdout_str,
                           const gchar *stderr_str,
                           gpointer user_data) {
    (void)user_data;
    app->is_backing_up = FALSE;
    sync_ui_state(app);

    const char *s = stdout_str ? stdout_str : "";
    const char *end = s + strlen(s);
    gchar *top_status = json_get_string(s, end, "status");
    gchar *top_error = json_get_string(s, end, "error");

    if (exit_code == 0 && top_status && strcmp(top_status, "skipped") == 0) {
        const gchar *msg = (top_error && top_error[0])
                               ? top_error
                               : "Leave Sample data mode in Chavanni before backing up your real portfolio.";
        set_feedback_text(app, "Backup skipped (Sample data mode).");
        show_nonblocking_dialog(app, GTK_MESSAGE_INFO, "Backup skipped", msg, FALSE, NULL);
        g_free(top_status);
        g_free(top_error);
        return;
    }

    if (exit_code != 0 || !top_status || strcmp(top_status, "failed") == 0) {
        gchar *err_trim = g_strstrip(g_strdup(stderr_str ? stderr_str : ""));
        const gchar *msg = (top_error && top_error[0])
                               ? top_error
                               : (err_trim[0] ? err_trim : "Backup failed. Check the logs folder for details.");
        set_feedback_text(app, "Last backup failed.");
        show_nonblocking_dialog(app, GTK_MESSAGE_ERROR, "Backup failed", msg, TRUE, NULL);
        g_free(err_trim);
        g_free(top_status);
        g_free(top_error);
        return;
    }

    const char *sum_start = NULL;
    const char *sum_end = NULL;
    gchar *backup_path = NULL;
    gchar *second_status = NULL;
    gchar *second_error = NULL;

    if (json_get_object(s, end, "summary", &sum_start, &sum_end)) {
        backup_path = json_get_string(sum_start, sum_end, "backup_path");
        const char *sec_start = NULL;
        const char *sec_end = NULL;
        if (json_get_object(sum_start, sum_end, "second_backup", &sec_start, &sec_end)) {
            second_status = json_get_string(sec_start, sec_end, "status");
            second_error = json_get_string(sec_start, sec_end, "error");
        }
    }

    if (second_status &&
        (strcmp(second_status, "failed") == 0 || strcmp(second_status, "error") == 0)) {
        gchar *msg = g_strdup_printf(
            "Your local backup succeeded in %s, but copying to your second backup folder reported: %s",
            app->backups_dir,
            (second_error && second_error[0]) ? second_error : "The second backup folder could not be written."
        );
        set_feedback_text(app, "Local backup saved (second backup warning).");
        show_nonblocking_dialog(
            app,
            GTK_MESSAGE_WARNING,
            "Backup saved locally (second folder warning)",
            msg,
            FALSE,
            NULL
        );
        g_free(msg);
    } else {
        const gchar *dest = (backup_path && backup_path[0]) ? backup_path : app->backups_dir;
        gchar *msg = g_strdup_printf("A verified backup was saved to:\n%s", dest);
        set_feedback_text(app, "Backup complete.");
        show_nonblocking_dialog(app, GTK_MESSAGE_INFO, "Backup complete", msg, FALSE, NULL);
        g_free(msg);
    }

    g_free(backup_path);
    g_free(second_status);
    g_free(second_error);
    g_free(top_status);
    g_free(top_error);
}

static void trigger_backup(ChavanniApp *app) {
    if (app->is_backing_up || app->is_quitting) {
        return;
    }
    app->is_backing_up = TRUE;
    set_feedback_text(app, "Backing up…");
    sync_ui_state(app);

    const gchar *args[] = { "desktop-helper", "backup", NULL };
    run_python_async(app, args, on_backup_done, NULL);
}

static void on_update_check_done(ChavanniApp *app,
                                 gint exit_code,
                                 const gchar *stdout_str,
                                 const gchar *stderr_str,
                                 gpointer user_data) {
    (void)stderr_str;
    gboolean user_initiated = GPOINTER_TO_INT(user_data) != 0;
    app->is_checking_update = FALSE;

    const char *s = stdout_str ? stdout_str : "";
    const char *end = s + strlen(s);

    gboolean update_avail = FALSE;
    gboolean has_update_flag = (exit_code == 0) && json_get_bool(s, end, "update_available", &update_avail);
    gboolean disabled = FALSE;
    json_get_bool(s, end, "disabled", &disabled);
    gchar *latest = json_get_string(s, end, "latest_version");
    gchar *release_url = json_get_string(s, end, "release_url");
    gchar *err_msg = json_get_string(s, end, "error");

    if (has_update_flag && update_avail && latest && latest[0] && is_valid_release_url(release_url)) {
        g_free(app->pending_release_url);
        g_free(app->pending_latest_version);
        app->pending_release_url = g_strdup(release_url);
        app->pending_latest_version = g_strdup(latest);
        sync_ui_state(app);

        if (user_initiated) {
            gchar *title = g_strdup_printf("Chavanni v%s is available", latest);
            gchar *body = g_strdup_printf(
                "You are running v%s. Download the latest release from GitHub.",
                app->app_version
            );
            show_nonblocking_dialog(app, GTK_MESSAGE_INFO, title, body, FALSE, release_url);
            g_free(title);
            g_free(body);
        }
    } else {
        g_free(app->pending_release_url);
        g_free(app->pending_latest_version);
        app->pending_release_url = NULL;
        app->pending_latest_version = NULL;
        sync_ui_state(app);

        if (user_initiated) {
            if (exit_code != 0 && !has_update_flag) {
                show_nonblocking_dialog(
                    app,
                    GTK_MESSAGE_WARNING,
                    "Could not check for updates",
                    "Unable to reach GitHub releases right now. Try again later.",
                    FALSE,
                    NULL
                );
            } else if (disabled) {
                show_nonblocking_dialog(
                    app,
                    GTK_MESSAGE_INFO,
                    "Update checks are disabled",
                    (err_msg && err_msg[0]) ? err_msg : "CHAVANNI_NO_UPDATE_CHECK is enabled in your environment.",
                    FALSE,
                    NULL
                );
            } else if (err_msg && err_msg[0]) {
                show_nonblocking_dialog(
                    app,
                    GTK_MESSAGE_WARNING,
                    "Could not check for updates",
                    err_msg,
                    FALSE,
                    NULL
                );
            } else {
                gchar *body = g_strdup_printf(
                    "Chavanni v%s is the latest release.", app->app_version);
                show_nonblocking_dialog(app, GTK_MESSAGE_INFO, "You are up to date", body, FALSE, NULL);
                g_free(body);
            }
        }
    }

    g_free(latest);
    g_free(release_url);
    g_free(err_msg);
}

static void run_update_check(ChavanniApp *app, gboolean force, gboolean user_initiated) {
    if (app->is_checking_update || app->is_quitting) {
        return;
    }
    app->is_checking_update = TRUE;
    sync_ui_state(app);

    const gchar *args_force[] = { "desktop-helper", "check-update", "--force", NULL };
    const gchar *args_normal[] = { "desktop-helper", "check-update", NULL };
    run_python_async(
        app,
        force ? args_force : args_normal,
        on_update_check_done,
        GINT_TO_POINTER(user_initiated ? 1 : 0)
    );
}

static gboolean on_startup_update_timer(gpointer user_data) {
    ChavanniApp *app = (ChavanniApp *)user_data;
    app->update_startup_timer_id = 0;
    run_update_check(app, FALSE, FALSE);
    return G_SOURCE_REMOVE;
}

static gboolean on_periodic_update_timer(gpointer user_data) {
    ChavanniApp *app = (ChavanniApp *)user_data;
    run_update_check(app, FALSE, FALSE);
    return G_SOURCE_CONTINUE;
}

static gboolean on_shutdown_poll(gpointer user_data) {
    ChavanniApp *app = (ChavanniApp *)user_data;
    if (app->server_pid <= 0) {
        app->shutdown_poll_id = 0;
        g_application_quit(G_APPLICATION(app->gtk_app));
        return G_SOURCE_REMOVE;
    }
    app->shutdown_ticks++;
    /* Up to 20s (200 * 100ms) for uvicorn to flush WAL and release lock cleanly */
    if (app->shutdown_ticks >= 200) {
        kill(app->server_pid, SIGKILL);
        app->shutdown_poll_id = 0;
        g_application_quit(G_APPLICATION(app->gtk_app));
        return G_SOURCE_REMOVE;
    }
    return G_SOURCE_CONTINUE;
}

static void begin_graceful_shutdown(ChavanniApp *app) {
    if (app->is_quitting) {
        return;
    }
    app->is_quitting = TRUE;

    if (app->update_startup_timer_id) {
        g_source_remove(app->update_startup_timer_id);
        app->update_startup_timer_id = 0;
    }
    if (app->update_periodic_timer_id) {
        g_source_remove(app->update_periodic_timer_id);
        app->update_periodic_timer_id = 0;
    }

    sync_ui_state(app);

    if ((!app->owns_server && !app->is_starting_server) || app->server_pid <= 0) {
        g_application_quit(G_APPLICATION(app->gtk_app));
        return;
    }

    kill(app->server_pid, SIGTERM);
    app->shutdown_ticks = 0;
    app->shutdown_poll_id = g_timeout_add(100, on_shutdown_poll, app);
}

/* -------------------------------------------------------------------------
 * UI state synchronization (both Tray Menu and Fallback Window)
 * ------------------------------------------------------------------------- */

static void sync_ui_state(ChavanniApp *app) {
    gchar *status_text = NULL;
    const gchar *quit_label = "Quit Chavanni";
    gboolean show_start = FALSE;

    if (app->is_quitting) {
        status_text = g_strdup("Chavanni — Stopping…");
        quit_label = app->owns_server ? "Quit Chavanni" : "Quit Launcher";
    } else {
        switch (app->server_state) {
            case STATE_STARTING:
                status_text = g_strdup_printf("Chavanni v%s — Starting…", app->app_version);
                quit_label = "Quit Chavanni";
                break;
            case STATE_RUNNING_OWNED:
                status_text = g_strdup_printf("Chavanni v%s — Running", app->app_version);
                quit_label = "Quit Chavanni";
                break;
            case STATE_RUNNING_EXTERNAL:
                status_text = g_strdup_printf("Chavanni v%s — Running (started externally)", app->app_version);
                quit_label = "Quit Launcher";
                break;
            case STATE_STOPPED:
                status_text = g_strdup("Chavanni — Stopped");
                quit_label = "Quit Launcher";
                show_start = TRUE;
                break;
            case STATE_FAILED:
                status_text = g_strdup("Chavanni — Could not start");
                quit_label = "Quit Launcher";
                show_start = TRUE;
                break;
        }
    }

    gboolean interactive = !app->is_quitting;
    const gchar *backup_label = app->is_backing_up ? "Backing up…" : "Back up now";
    const gchar *check_upd_label = app->is_checking_update ? "Checking for updates…" : "Check for updates";

    gchar *upd_avail_label = NULL;
    if (app->pending_latest_version && app->pending_release_url) {
        upd_avail_label = g_strdup_printf(
            "Update available (v%s) — Download…", app->pending_latest_version);
    }

    /* Update tray menu items */
    if (app->menu_status_item) {
        gtk_menu_item_set_label(GTK_MENU_ITEM(app->menu_status_item), status_text);
    }
    if (app->menu_open_item) {
        gtk_widget_set_sensitive(app->menu_open_item, interactive);
    }
    if (app->menu_start_item) {
        gtk_widget_set_visible(app->menu_start_item, show_start);
        gtk_widget_set_sensitive(app->menu_start_item, interactive && show_start);
    }
    if (app->menu_backup_item) {
        gtk_menu_item_set_label(GTK_MENU_ITEM(app->menu_backup_item), backup_label);
        gtk_widget_set_sensitive(app->menu_backup_item, interactive && !app->is_backing_up);
    }
    if (app->menu_update_avail_item) {
        if (upd_avail_label) {
            gtk_menu_item_set_label(GTK_MENU_ITEM(app->menu_update_avail_item), upd_avail_label);
            gtk_widget_show(app->menu_update_avail_item);
        } else {
            gtk_widget_hide(app->menu_update_avail_item);
        }
    }
    if (app->menu_check_updates_item) {
        gtk_menu_item_set_label(GTK_MENU_ITEM(app->menu_check_updates_item), check_upd_label);
        gtk_widget_set_sensitive(app->menu_check_updates_item, interactive && !app->is_checking_update);
    }
    if (app->menu_quit_item) {
        gtk_menu_item_set_label(GTK_MENU_ITEM(app->menu_quit_item), quit_label);
        gtk_widget_set_sensitive(app->menu_quit_item, interactive);
    }

    /* Update fallback window widgets */
    if (app->win_status_label) {
        gchar *markup = g_markup_printf_escaped("<b>%s</b>", status_text);
        gtk_label_set_markup(GTK_LABEL(app->win_status_label), markup);
        g_free(markup);
    }
    if (app->win_open_btn) {
        gtk_widget_set_sensitive(app->win_open_btn, interactive);
    }
    if (app->win_start_btn) {
        gtk_widget_set_visible(app->win_start_btn, show_start);
        gtk_widget_set_sensitive(app->win_start_btn, interactive && show_start);
    }
    if (app->win_backup_btn) {
        gtk_button_set_label(GTK_BUTTON(app->win_backup_btn), backup_label);
        gtk_widget_set_sensitive(app->win_backup_btn, interactive && !app->is_backing_up);
    }
    if (app->win_update_avail_btn) {
        if (upd_avail_label) {
            gtk_button_set_label(GTK_BUTTON(app->win_update_avail_btn), upd_avail_label);
            gtk_widget_show(app->win_update_avail_btn);
        } else {
            gtk_widget_hide(app->win_update_avail_btn);
        }
    }
    if (app->win_check_updates_btn) {
        gtk_button_set_label(GTK_BUTTON(app->win_check_updates_btn), check_upd_label);
        gtk_widget_set_sensitive(app->win_check_updates_btn, interactive && !app->is_checking_update);
    }
    if (app->win_quit_btn) {
        gtk_button_set_label(GTK_BUTTON(app->win_quit_btn), quit_label);
        gtk_widget_set_sensitive(app->win_quit_btn, interactive);
    }

    g_free(status_text);
    g_free(upd_avail_label);
}

/* -------------------------------------------------------------------------
 * Widget Signal Callbacks
 * ------------------------------------------------------------------------- */

static void on_open_clicked(GtkWidget *w, gpointer user_data) {
    (void)w;
    open_chavanni((ChavanniApp *)user_data);
}

static void on_start_clicked(GtkWidget *w, gpointer user_data) {
    (void)w;
    start_server((ChavanniApp *)user_data, FALSE);
}

static void on_backup_clicked(GtkWidget *w, gpointer user_data) {
    (void)w;
    trigger_backup((ChavanniApp *)user_data);
}

static void on_menu_autostart_toggled(GtkCheckMenuItem *item, gpointer user_data) {
    handle_autostart_toggle((ChavanniApp *)user_data, gtk_check_menu_item_get_active(item));
}

static void on_win_autostart_toggled(GtkToggleButton *btn, gpointer user_data) {
    handle_autostart_toggle((ChavanniApp *)user_data, gtk_toggle_button_get_active(btn));
}

static void on_update_download_clicked(GtkWidget *w, gpointer user_data) {
    (void)w;
    ChavanniApp *app = (ChavanniApp *)user_data;
    if (app->pending_release_url) {
        open_url(app, app->pending_release_url);
    }
}

static void on_check_updates_clicked(GtkWidget *w, gpointer user_data) {
    (void)w;
    run_update_check((ChavanniApp *)user_data, TRUE, TRUE);
}

static void on_open_data_clicked(GtkWidget *w, gpointer user_data) {
    (void)w;
    ChavanniApp *app = (ChavanniApp *)user_data;
    open_folder(app, app->data_dir);
}

static void on_open_logs_clicked(GtkWidget *w, gpointer user_data) {
    (void)w;
    ChavanniApp *app = (ChavanniApp *)user_data;
    open_folder(app, app->logs_dir);
}

static void on_quit_clicked(GtkWidget *w, gpointer user_data) {
    (void)w;
    begin_graceful_shutdown((ChavanniApp *)user_data);
}

static gboolean on_window_delete_event(GtkWidget *w, GdkEvent *event, gpointer user_data) {
    (void)event;
    ChavanniApp *app = (ChavanniApp *)user_data;
    if (app->in_tray_mode) {
        gtk_widget_hide(w);
        return TRUE;
    }
    begin_graceful_shutdown(app);
    return TRUE;
}

/* -------------------------------------------------------------------------
 * Build Tray Menu & Fallback Control Window
 * ------------------------------------------------------------------------- */

static void build_tray_menu(ChavanniApp *app) {
    app->tray_menu = gtk_menu_new();

    app->menu_status_item = gtk_menu_item_new_with_label("Chavanni — Starting…");
    gtk_widget_set_sensitive(app->menu_status_item, FALSE);
    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), app->menu_status_item);

    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), gtk_separator_menu_item_new());

    app->menu_open_item = gtk_menu_item_new_with_label("Open Chavanni");
    g_signal_connect(app->menu_open_item, "activate", G_CALLBACK(on_open_clicked), app);
    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), app->menu_open_item);

    app->menu_start_item = gtk_menu_item_new_with_label("Start Chavanni");
    g_signal_connect(app->menu_start_item, "activate", G_CALLBACK(on_start_clicked), app);
    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), app->menu_start_item);

    app->menu_backup_item = gtk_menu_item_new_with_label("Back up now");
    g_signal_connect(app->menu_backup_item, "activate", G_CALLBACK(on_backup_clicked), app);
    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), app->menu_backup_item);

    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), gtk_separator_menu_item_new());

    app->menu_autostart_item = gtk_check_menu_item_new_with_label("Start at login");
    g_signal_connect(app->menu_autostart_item, "toggled", G_CALLBACK(on_menu_autostart_toggled), app);
    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), app->menu_autostart_item);

    app->menu_update_avail_item = gtk_menu_item_new_with_label("Update available — Download…");
    g_signal_connect(app->menu_update_avail_item, "activate", G_CALLBACK(on_update_download_clicked), app);
    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), app->menu_update_avail_item);

    app->menu_check_updates_item = gtk_menu_item_new_with_label("Check for updates");
    g_signal_connect(app->menu_check_updates_item, "activate", G_CALLBACK(on_check_updates_clicked), app);
    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), app->menu_check_updates_item);

    app->menu_open_data_item = gtk_menu_item_new_with_label("Open Data Folder");
    g_signal_connect(app->menu_open_data_item, "activate", G_CALLBACK(on_open_data_clicked), app);
    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), app->menu_open_data_item);

    app->menu_open_logs_item = gtk_menu_item_new_with_label("Open Logs");
    g_signal_connect(app->menu_open_logs_item, "activate", G_CALLBACK(on_open_logs_clicked), app);
    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), app->menu_open_logs_item);

    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), gtk_separator_menu_item_new());

    app->menu_quit_item = gtk_menu_item_new_with_label("Quit Chavanni");
    g_signal_connect(app->menu_quit_item, "activate", G_CALLBACK(on_quit_clicked), app);
    gtk_menu_shell_append(GTK_MENU_SHELL(app->tray_menu), app->menu_quit_item);

    gtk_widget_show_all(app->tray_menu);
    gtk_widget_hide(app->menu_start_item);
    gtk_widget_hide(app->menu_update_avail_item);
}

static void build_fallback_window(ChavanniApp *app) {
    app->window = gtk_application_window_new(app->gtk_app);
    gtk_window_set_title(GTK_WINDOW(app->window), "Chavanni");
    gtk_window_set_default_size(GTK_WINDOW(app->window), 360, -1);
    gtk_window_set_resizable(GTK_WINDOW(app->window), FALSE);
    gtk_window_set_position(GTK_WINDOW(app->window), GTK_WIN_POS_CENTER);
    g_signal_connect(app->window, "delete-event", G_CALLBACK(on_window_delete_event), app);

    /* Load bundled window icon if available */
    gchar *icon_png = g_build_filename(
        app->bundle_root, "share", "icons", "hicolor", "256x256", "apps", "chavanni.png", NULL);
    if (g_file_test(icon_png, G_FILE_TEST_EXISTS)) {
        gtk_window_set_icon_from_file(GTK_WINDOW(app->window), icon_png, NULL);
    } else {
        gtk_window_set_icon_name(GTK_WINDOW(app->window), "chavanni");
    }
    g_free(icon_png);

    GtkWidget *vbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
    gtk_container_set_border_width(GTK_CONTAINER(vbox), 18);
    gtk_container_add(GTK_CONTAINER(app->window), vbox);

    app->win_status_label = gtk_label_new(NULL);
    gtk_label_set_xalign(GTK_LABEL(app->win_status_label), 0.0f);
    gtk_label_set_line_wrap(GTK_LABEL(app->win_status_label), TRUE);
    gtk_box_pack_start(GTK_BOX(vbox), app->win_status_label, FALSE, FALSE, 0);

    app->win_feedback_label = gtk_label_new("");
    gtk_label_set_xalign(GTK_LABEL(app->win_feedback_label), 0.0f);
    gtk_label_set_line_wrap(GTK_LABEL(app->win_feedback_label), TRUE);
    gtk_style_context_add_class(gtk_widget_get_style_context(app->win_feedback_label), "dim-label");
    gtk_box_pack_start(GTK_BOX(vbox), app->win_feedback_label, FALSE, FALSE, 0);

    app->win_open_btn = gtk_button_new_with_label("Open Chavanni");
    gtk_style_context_add_class(gtk_widget_get_style_context(app->win_open_btn), "suggested-action");
    g_signal_connect(app->win_open_btn, "clicked", G_CALLBACK(on_open_clicked), app);
    gtk_box_pack_start(GTK_BOX(vbox), app->win_open_btn, FALSE, FALSE, 0);

    app->win_start_btn = gtk_button_new_with_label("Start Chavanni");
    g_signal_connect(app->win_start_btn, "clicked", G_CALLBACK(on_start_clicked), app);
    gtk_box_pack_start(GTK_BOX(vbox), app->win_start_btn, FALSE, FALSE, 0);

    app->win_backup_btn = gtk_button_new_with_label("Back up now");
    g_signal_connect(app->win_backup_btn, "clicked", G_CALLBACK(on_backup_clicked), app);
    gtk_box_pack_start(GTK_BOX(vbox), app->win_backup_btn, FALSE, FALSE, 0);

    app->win_update_avail_btn = gtk_button_new_with_label("Update available — Download…");
    g_signal_connect(app->win_update_avail_btn, "clicked", G_CALLBACK(on_update_download_clicked), app);
    gtk_box_pack_start(GTK_BOX(vbox), app->win_update_avail_btn, FALSE, FALSE, 0);

    app->win_check_updates_btn = gtk_button_new_with_label("Check for updates");
    g_signal_connect(app->win_check_updates_btn, "clicked", G_CALLBACK(on_check_updates_clicked), app);
    gtk_box_pack_start(GTK_BOX(vbox), app->win_check_updates_btn, FALSE, FALSE, 0);

    GtkWidget *folder_row = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_box_set_homogeneous(GTK_BOX(folder_row), TRUE);

    app->win_open_data_btn = gtk_button_new_with_label("Open Data Folder");
    g_signal_connect(app->win_open_data_btn, "clicked", G_CALLBACK(on_open_data_clicked), app);
    gtk_box_pack_start(GTK_BOX(folder_row), app->win_open_data_btn, TRUE, TRUE, 0);

    app->win_open_logs_btn = gtk_button_new_with_label("Open Logs");
    g_signal_connect(app->win_open_logs_btn, "clicked", G_CALLBACK(on_open_logs_clicked), app);
    gtk_box_pack_start(GTK_BOX(folder_row), app->win_open_logs_btn, TRUE, TRUE, 0);

    gtk_box_pack_start(GTK_BOX(vbox), folder_row, FALSE, FALSE, 0);

    app->win_autostart_check = gtk_check_button_new_with_label("Start at login");
    g_signal_connect(app->win_autostart_check, "toggled", G_CALLBACK(on_win_autostart_toggled), app);
    gtk_box_pack_start(GTK_BOX(vbox), app->win_autostart_check, FALSE, FALSE, 2);

    gtk_box_pack_start(GTK_BOX(vbox), gtk_separator_new(GTK_ORIENTATION_HORIZONTAL), FALSE, FALSE, 4);

    app->win_quit_btn = gtk_button_new_with_label("Quit Chavanni");
    g_signal_connect(app->win_quit_btn, "clicked", G_CALLBACK(on_quit_clicked), app);
    gtk_box_pack_start(GTK_BOX(vbox), app->win_quit_btn, FALSE, FALSE, 0);

    /* Realize child visibility flags cleanly before showing/hiding window */
    gtk_widget_show_all(vbox);
    gtk_widget_hide(app->win_feedback_label);
    gtk_widget_hide(app->win_start_btn);
    gtk_widget_hide(app->win_update_avail_btn);
}

/* -------------------------------------------------------------------------
 * Dynamic AppIndicator3 + D-Bus StatusNotifierWatcher Tray Host Detection
 * ------------------------------------------------------------------------- */

static gboolean load_symbol(void *handle, const char *name, void *fn_ptr_out) {
    void *sym = dlsym(handle, name);
    if (!sym) {
        return FALSE;
    }
    memcpy(fn_ptr_out, &sym, sizeof(sym));
    return TRUE;
}

static void init_dynamic_appindicator(ChavanniApp *app) {
    app->ai_dl_handle = dlopen("libayatana-appindicator3.so.1", RTLD_LAZY | RTLD_LOCAL);
    if (!app->ai_dl_handle) {
        app->ai_dl_handle = dlopen("libappindicator3.so.1", RTLD_LAZY | RTLD_LOCAL);
    }
    if (!app->ai_dl_handle) {
        return;
    }

    if (!load_symbol(app->ai_dl_handle, "app_indicator_new", &app->ai_new) ||
        !load_symbol(app->ai_dl_handle, "app_indicator_set_status", &app->ai_set_status) ||
        !load_symbol(app->ai_dl_handle, "app_indicator_set_menu", &app->ai_set_menu) ||
        !load_symbol(app->ai_dl_handle, "app_indicator_set_icon_full", &app->ai_set_icon_full) ||
        !load_symbol(app->ai_dl_handle, "app_indicator_set_title", &app->ai_set_title)) {
        dlclose(app->ai_dl_handle);
        app->ai_dl_handle = NULL;
        return;
    }

    /* Optional symbol for bundled hicolor icon theme lookup */
    load_symbol(app->ai_dl_handle, "app_indicator_set_icon_theme_path", &app->ai_set_icon_theme_path);

    gchar *icon_theme_dir = g_build_filename(app->bundle_root, "share", "icons", "hicolor", NULL);
    gchar *icon_svg = g_build_filename(
        app->bundle_root, "share", "icons", "hicolor", "scalable", "apps", "chavanni.svg", NULL);

    app->indicator = app->ai_new("in.chavanni.Desktop", "chavanni", AI_CATEGORY_APPLICATION_STATUS);
    if (app->indicator) {
        if (app->ai_set_icon_theme_path && g_file_test(icon_theme_dir, G_FILE_TEST_IS_DIR)) {
            app->ai_set_icon_theme_path(app->indicator, icon_theme_dir);
            app->ai_set_icon_full(app->indicator, "chavanni", "Chavanni");
        } else if (g_file_test(icon_svg, G_FILE_TEST_EXISTS)) {
            app->ai_set_icon_full(app->indicator, icon_svg, "Chavanni");
        } else {
            app->ai_set_icon_full(app->indicator, "chavanni", "Chavanni");
        }
        app->ai_set_title(app->indicator, "Chavanni");
        app->ai_set_menu(app->indicator, GTK_MENU(app->tray_menu));
        app->ai_set_status(app->indicator, AI_STATUS_PASSIVE);
    }

    g_free(icon_theme_dir);
    g_free(icon_svg);
}

static gboolean query_status_notifier_host_registered(GDBusConnection *dbus) {
    if (!dbus) {
        return FALSE;
    }
    GError *err = NULL;
    GVariant *res = g_dbus_connection_call_sync(
        dbus,
        "org.kde.StatusNotifierWatcher",
        "/StatusNotifierWatcher",
        "org.freedesktop.DBus.Properties",
        "Get",
        g_variant_new("(ss)", "org.kde.StatusNotifierWatcher", "IsStatusNotifierHostRegistered"),
        G_VARIANT_TYPE("(v)"),
        G_DBUS_CALL_FLAGS_NONE,
        1000,
        NULL,
        &err
    );
    if (!res) {
        g_clear_error(&err);
        return FALSE;
    }

    GVariant *inner = NULL;
    g_variant_get(res, "(v)", &inner);
    gboolean registered = FALSE;
    if (inner && g_variant_is_of_type(inner, G_VARIANT_TYPE_BOOLEAN)) {
        registered = g_variant_get_boolean(inner);
    }
    if (inner) {
        g_variant_unref(inner);
    }
    g_variant_unref(res);
    return registered;
}

static void on_tray_host_signal(GDBusConnection *connection,
                                const gchar *sender_name,
                                const gchar *object_path,
                                const gchar *interface_name,
                                const gchar *signal_name,
                                GVariant *parameters,
                                gpointer user_data) {
    (void)connection;
    (void)sender_name;
    (void)object_path;
    (void)interface_name;
    (void)parameters;
    ChavanniApp *app = (ChavanniApp *)user_data;

    if (g_strcmp0(signal_name, "StatusNotifierHostRegistered") == 0) {
        app->tray_host_registered = TRUE;
    } else if (g_strcmp0(signal_name, "StatusNotifierHostUnregistered") == 0) {
        app->tray_host_registered = query_status_notifier_host_registered(app->dbus);
    }
    update_tray_mode(app);
}

static void init_dbus_tray_monitor(ChavanniApp *app) {
    GError *err = NULL;
    app->dbus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, &err);
    if (!app->dbus) {
        g_clear_error(&err);
        app->tray_host_registered = FALSE;
        return;
    }

    app->tray_host_registered = query_status_notifier_host_registered(app->dbus);

    app->dbus_reg_sub_id = g_dbus_connection_signal_subscribe(
        app->dbus,
        "org.kde.StatusNotifierWatcher",
        "org.kde.StatusNotifierWatcher",
        "StatusNotifierHostRegistered",
        "/StatusNotifierWatcher",
        NULL,
        G_DBUS_SIGNAL_FLAGS_NONE,
        on_tray_host_signal,
        app,
        NULL
    );

    app->dbus_unreg_sub_id = g_dbus_connection_signal_subscribe(
        app->dbus,
        "org.kde.StatusNotifierWatcher",
        "org.kde.StatusNotifierWatcher",
        "StatusNotifierHostUnregistered",
        "/StatusNotifierWatcher",
        NULL,
        G_DBUS_SIGNAL_FLAGS_NONE,
        on_tray_host_signal,
        app,
        NULL
    );
}

static void update_tray_mode(ChavanniApp *app) {
    gboolean use_tray = (app->indicator != NULL && app->tray_host_registered);
    app->in_tray_mode = use_tray;

    if (use_tray) {
        app->ai_set_status(app->indicator, AI_STATUS_ACTIVE);
        if (app->window) {
            gtk_widget_hide(app->window);
        }
    } else {
        if (app->indicator) {
            app->ai_set_status(app->indicator, AI_STATUS_PASSIVE);
        }
        if (app->window) {
            gtk_widget_show(app->window);
            sync_ui_state(app);
        }
    }
}

/* -------------------------------------------------------------------------
 * GtkApplication command-line & shutdown handlers
 * ------------------------------------------------------------------------- */

static int on_command_line(GApplication *gapp,
                           GApplicationCommandLine *cmdline,
                           gpointer user_data) {
    ChavanniApp *app = (ChavanniApp *)user_data;

    if (app->initialized) {
        /* Subsequent launch: reopen Chavanni in browser and present fallback window if active */
        open_chavanni(app);
        if (!app->in_tray_mode && app->window) {
            gtk_window_present(GTK_WINDOW(app->window));
        }
        return 0;
    }

    app->initialized = TRUE;
    /* Keep the primary instance alive when running in tray mode with no visible window */
    g_application_hold(gapp);

    gboolean no_browser = FALSE;
    gint argc = 0;
    gchar **argv = g_application_command_line_get_arguments(cmdline, &argc);
    for (gint i = 1; i < argc; i++) {
        if (g_strcmp0(argv[i], "--no-browser") == 0 ||
            g_strcmp0(argv[i], "--autostart") == 0) {
            no_browser = TRUE;
        }
    }
    g_strfreev(argv);

    resolve_paths(app);
    build_tray_menu(app);
    build_fallback_window(app);
    sync_autostart_widgets(app);

    init_dynamic_appindicator(app);
    init_dbus_tray_monitor(app);
    update_tray_mode(app);
    sync_ui_state(app);

    start_server(app, no_browser);

    /* Silent update check 5s after startup (uses 24h cache) and every 24h thereafter */
    app->update_startup_timer_id = g_timeout_add_seconds(5, on_startup_update_timer, app);
    app->update_periodic_timer_id = g_timeout_add_seconds(24 * 3600, on_periodic_update_timer, app);

    return 0;
}

static void on_app_shutdown(GApplication *gapp, gpointer user_data) {
    (void)gapp;
    ChavanniApp *app = (ChavanniApp *)user_data;

    if (app->dbus) {
        if (app->dbus_reg_sub_id) {
            g_dbus_connection_signal_unsubscribe(app->dbus, app->dbus_reg_sub_id);
        }
        if (app->dbus_unreg_sub_id) {
            g_dbus_connection_signal_unsubscribe(app->dbus, app->dbus_unreg_sub_id);
        }
        g_object_unref(app->dbus);
        app->dbus = NULL;
    }
    if (app->status_watch_id) {
        g_source_remove(app->status_watch_id);
    }
    if (app->status_chan) {
        g_io_channel_unref(app->status_chan);
    }
    if (app->status_buf) {
        g_string_free(app->status_buf, TRUE);
    }
    if (app->stderr_watch_id) {
        g_source_remove(app->stderr_watch_id);
    }
    if (app->stderr_chan) {
        g_io_channel_unref(app->stderr_chan);
    }
    if (app->stderr_buf) {
        g_string_free(app->stderr_buf, TRUE);
    }

    g_free(app->self_exe);
    g_free(app->bundle_root);
    g_free(app->python_path);
    g_free(app->data_dir);
    g_free(app->config_dir);
    g_free(app->backups_dir);
    g_free(app->logs_dir);
    g_free(app->app_version);
    g_free(app->pending_release_url);
    g_free(app->pending_latest_version);
}

static gboolean on_unix_signal(gpointer user_data) {
    ChavanniApp *app = (ChavanniApp *)user_data;
    begin_graceful_shutdown(app);
    return G_SOURCE_REMOVE;
}

int main(int argc, char **argv) {
    ChavanniApp app;
    memset(&app, 0, sizeof(app));
    app.status_buf = g_string_new(NULL);
    app.stderr_buf = g_string_new(NULL);

    app.gtk_app = gtk_application_new(
        "in.chavanni.Desktop",
        G_APPLICATION_HANDLES_COMMAND_LINE
    );
    g_signal_connect(app.gtk_app, "command-line", G_CALLBACK(on_command_line), &app);
    g_signal_connect(app.gtk_app, "shutdown", G_CALLBACK(on_app_shutdown), &app);

    g_unix_signal_add(SIGTERM, on_unix_signal, &app);
    g_unix_signal_add(SIGINT, on_unix_signal, &app);

    int status = g_application_run(G_APPLICATION(app.gtk_app), argc, argv);
    g_object_unref(app.gtk_app);
    return status;
}
