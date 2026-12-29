// GTK 3 exposes the seat's wl_pointer but has no relative-motion API.
// Let GDK dispatch this extension on its existing Wayland connection.
#include <string.h>
#include <gtk/gtk.h>
#include <gdk/gdkwayland.h>
#include "relative-pointer.h"

struct pointer_watch {
    GdkDisplay *display;
    struct wl_registry *registry;
    uint32_t manager_name;
    struct zwp_relative_pointer_v1 *pointer;
    void (*motion)(double, double);
};

static void relative_motion(void *data, struct zwp_relative_pointer_v1 *pointer,
                            uint32_t hi, uint32_t lo, wl_fixed_t dx, wl_fixed_t dy,
                            wl_fixed_t raw_x, wl_fixed_t raw_y) {
    struct pointer_watch *watch = data;
    watch->motion(wl_fixed_to_double(dx), wl_fixed_to_double(dy));
}

static const struct zwp_relative_pointer_v1_listener motion_listener = { relative_motion };

static void start_pointer(struct pointer_watch *watch) {
    if (!watch->motion || !watch->manager_name || watch->pointer)
        return;

    GdkSeat *seat = gdk_display_get_default_seat(watch->display);
    GdkDevice *device = seat ? gdk_seat_get_pointer(seat) : NULL;
    struct wl_pointer *pointer = device ? gdk_wayland_device_get_wl_pointer(device) : NULL;
    if (!pointer)
        return;

    struct zwp_relative_pointer_manager_v1 *manager =
        wl_registry_bind(watch->registry, watch->manager_name, &zwp_relative_pointer_manager_v1_interface, 1);
    watch->pointer = zwp_relative_pointer_manager_v1_get_relative_pointer(manager, pointer);
    zwp_relative_pointer_v1_add_listener(watch->pointer, &motion_listener, watch);
    zwp_relative_pointer_manager_v1_destroy(manager);
}

static void global(void *data, struct wl_registry *registry, uint32_t name,
                   const char *interface, uint32_t version) {
    struct pointer_watch *watch = data;
    if (strcmp(interface, zwp_relative_pointer_manager_v1_interface.name) == 0) {
        watch->manager_name = name;
        start_pointer(watch);
    }
}

static void global_remove(void *data, struct wl_registry *registry, uint32_t name) {
    struct pointer_watch *watch = data;
    if (name == watch->manager_name)
        watch->manager_name = 0;
}

static const struct wl_registry_listener registry_listener = { global, global_remove };

static void stop_watch(gpointer data) {
    struct pointer_watch *watch = data;
    if (watch->pointer)
        zwp_relative_pointer_v1_destroy(watch->pointer);
    wl_registry_destroy(watch->registry);
    g_free(watch);
}

void overlay_watch_pointer(GtkApplicationWindow *window, void (*motion)(double, double)) {
    struct pointer_watch *watch = g_object_get_data(G_OBJECT(window), "overlay-pointer");
    if (!watch) {
        if (!motion)
            return;
        // Wayland retains server-side registries until the client disconnects.
        watch = g_new0(struct pointer_watch, 1);
        watch->display = gtk_widget_get_display(GTK_WIDGET(window));
        watch->registry = wl_display_get_registry(gdk_wayland_display_get_wl_display(watch->display));
        wl_registry_add_listener(watch->registry, &registry_listener, watch);
        g_object_set_data_full(G_OBJECT(window), "overlay-pointer", watch, stop_watch);
    }
    watch->motion = motion;
    if (motion) {
        start_pointer(watch);
    } else if (watch->pointer) {
        zwp_relative_pointer_v1_destroy(watch->pointer);
        watch->pointer = NULL;
    }
}
