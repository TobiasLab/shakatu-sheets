use gtk::{
    gdk::{Rectangle, WindowTypeHint},
    prelude::*,
};
use gtk_layer_shell::{Edge, KeyboardMode, Layer, LayerShell};
use std::cell::{Cell, RefCell};
use tauri::Manager;

use crate::session_overlay_window::OverlayAdjustment;

pub(crate) fn configure_session_overlay(app: &tauri::AppHandle) -> tauri::Result<bool> {
    let Some(overlay) = app.get_webview_window("session-overlay") else {
        return Ok(false);
    };
    let window = overlay.gtk_window()?;
    if !gtk_layer_shell::is_supported() {
        window.set_type_hint(WindowTypeHint::Utility);
        return Ok(false);
    }
    // Tauri's hidden GTK window has not been realized yet. A layer role must be
    // assigned before realization; trying afterward causes a Wayland protocol error.
    if window.is_realized() {
        return Err(tauri::Error::Anyhow(
            std::io::Error::other(
                "Session overlay was realized before Wayland layer-shell initialization",
            )
            .into(),
        ));
    }
    // WebKit has no natural minimum size. Layer Shell uses GTK requisitions,
    // not the ordinary window geometry hints; without this the first frame can
    // remain unpainted despite receiving a valid layer configure event.
    let (width, height) = window.size();
    window.set_size_request(width, height);
    // Disable Tao's xdg-toplevel resize-border handler for this layer surface.
    // The overlay supplies its own resize handle through GTK size requests.
    window.set_resizable(false);
    window.init_layer_shell();
    window.set_namespace("shakatu-session-overlay");
    window.set_layer(Layer::Overlay);
    window.set_anchor(Edge::Top, true);
    window.set_anchor(Edge::Left, true);
    window.set_layer_shell_margin(Edge::Top, 24);
    window.set_layer_shell_margin(Edge::Left, 24);
    window.set_exclusive_zone(0);
    // Allow deliberate interaction, without taking keyboard focus on opening.
    window.set_keyboard_mode(if gtk_layer_shell::protocol_version() >= 4 {
        KeyboardMode::OnDemand
    } else {
        KeyboardMode::None
    });
    if let Some(main) = app.get_webview_window("main") {
        if let Some(main_surface) = main.gtk_window()?.window() {
            if let Some(monitor) = window.display().monitor_at_window(&main_surface) {
                window.set_monitor(&monitor);
            }
        }
    }
    track_pointer(&window);
    // Keep the header reachable after content/scale/output changes.
    window.connect_size_allocate(|window, _| clamp_position(window));
    let weak_window = window.downgrade();
    window
        .display()
        .connect_monitor_removed(move |display, removed| {
            if let Some(window) = weak_window.upgrade() {
                if LayerShell::monitor(&window).as_ref() == Some(removed) {
                    end_drag(&window, None);
                    if let Some(next) = (0..display.n_monitors())
                        .filter_map(|i| display.monitor(i))
                        .find(|monitor| monitor != removed)
                    {
                        window.set_monitor(&next);
                        clamp_position(&window);
                    }
                }
            }
        });
    Ok(true)
}

fn monitor(window: &gtk::ApplicationWindow) -> Option<gtk::gdk::Monitor> {
    LayerShell::monitor(window)
        .or_else(|| {
            window
                .window()
                .and_then(|surface| window.display().monitor_at_window(&surface))
        })
        .or_else(|| window.display().primary_monitor())
        .or_else(|| window.display().monitor(0))
}

fn clamp_position(window: &gtk::ApplicationWindow) {
    let Some(monitor) = monitor(window) else {
        return;
    };
    let bounds = monitor.geometry();
    let (width, height) = window.size();
    let fitted_width = width.min(bounds.width().max(1));
    let fitted_height = height.min(bounds.height().max(1));
    if (fitted_width, fitted_height) != (width, height) {
        window.set_size_request(fitted_width, fitted_height);
        window.resize(1, 1);
    }
    let (x, y) = clamp_offset(
        window.layer_shell_margin(Edge::Left),
        window.layer_shell_margin(Edge::Top),
        fitted_width,
        fitted_height,
        bounds.width(),
        bounds.height(),
    );
    if x != window.layer_shell_margin(Edge::Left) {
        window.set_layer_shell_margin(Edge::Left, x);
    }
    if y != window.layer_shell_margin(Edge::Top) {
        window.set_layer_shell_margin(Edge::Top, y);
    }
}

fn clamp_offset(
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    screen_width: i32,
    screen_height: i32,
) -> (i32, i32) {
    (
        x.clamp(0, screen_width.saturating_sub(width).max(0)),
        y.clamp(0, screen_height.saturating_sub(height).max(0)),
    )
}

// The GTK capture phase precedes WebKit's pointerdown and the IPC round trip.
// Buffer motion from the press, but only move a window for a confirmed handle.
#[derive(Clone, Copy, Default)]
struct Motion {
    pressed: bool,
    limits: Option<Rectangle>,
    relative: Option<(f64, f64)>,
    local: (f64, f64),
}

impl Motion {
    fn add(&mut self, dx: f64, dy: f64) {
        if self.pressed && (dx != 0.0 || dy != 0.0) {
            let (x, y) = self.relative.get_or_insert((0., 0.));
            *x += dx;
            *y += dy;
            // Relative events include travel past the desktop edge. Discard
            // that excess so reversing direction follows the cursor again.
            if let Some(bounds) = self.limits {
                let left = f64::from(bounds.x());
                let top = f64::from(bounds.y());
                *x = x.clamp(left, left + f64::from(bounds.width()));
                *y = y.clamp(top, top + f64::from(bounds.height()));
            }
        }
    }
}

#[derive(Clone, Copy)]
enum Placement {
    Move(i32, i32),
    Resize(i32, i32),
}

impl Placement {
    fn delta(self, motion: Motion, release: Option<(i32, i32)>) -> (i32, i32) {
        // Never feed local motion back into a moving surface. The resize
        // origin stays fixed, so local offsets are safe there as a fallback.
        let (dx, dy) = match (self, motion.relative, release) {
            (Self::Resize(..), _, Some(delta)) => return delta,
            (_, Some(delta), _) => delta,
            (Self::Move(..), None, _) => return release.unwrap_or_default(),
            (Self::Resize(..), None, None) => motion.local,
        };
        (dx.round() as i32, dy.round() as i32)
    }
}

// One overlay, with GTK callbacks and synchronous commands on the same thread.
thread_local! {
    static MOTION: Cell<Motion> = Cell::default();
    static DRAG: RefCell<Option<(Placement, gtk::TickCallbackId)>> = const { RefCell::new(None) };
}

unsafe extern "C" {
    fn overlay_watch_pointer(
        window: *mut gtk::gdk::ffi::GdkWindow,
        motion: Option<extern "C" fn(f64, f64)>,
    );
}

extern "C" fn relative_motion(dx: f64, dy: f64) {
    let mut motion = MOTION.get();
    motion.add(dx, dy);
    MOTION.set(motion);
}

fn motion_limits(window: &gtk::ApplicationWindow, x: f64, y: f64) -> Option<Rectangle> {
    let output = monitor(window)?.geometry();
    let display = window.display();
    let desktop = (0..display.n_monitors())
        .filter_map(|i| display.monitor(i))
        .fold(output, |rect, monitor| rect.union(&monitor.geometry()));
    let start_x = output.x() + window.layer_shell_margin(Edge::Left) + x.round() as i32;
    let start_y = output.y() + window.layer_shell_margin(Edge::Top) + y.round() as i32;
    Some(Rectangle::new(
        desktop.x() - start_x,
        desktop.y() - start_y,
        desktop.width(),
        desktop.height(),
    ))
}

fn track_pointer(window: &gtk::ApplicationWindow) {
    window.connect_map(|window| {
        if let Some(surface) = window.window() {
            // GDK dispatches on the GTK thread. The listener is owned by
            // this Wayland GdkWindow until unmap or surface destruction.
            unsafe { overlay_watch_pointer(surface.as_ptr(), Some(relative_motion)) };
        }
    });
    let gesture = gtk::GestureDrag::new(window);
    gesture.set_propagation_phase(gtk::PropagationPhase::Capture);
    let weak_window = window.downgrade();
    gesture.connect_drag_begin(move |_, x, y| {
        // A reloaded webview can lose the previous pointerup.
        if let Some((_, tick)) = DRAG.take() {
            tick.remove();
        }
        MOTION.set(Motion {
            pressed: true,
            limits: weak_window
                .upgrade()
                .and_then(|window| motion_limits(&window, x, y)),
            ..Motion::default()
        });
    });
    gesture.connect_drag_update(|_, x, y| {
        MOTION.set(Motion {
            local: (x, y),
            ..MOTION.get()
        });
    });
    let weak_window = window.downgrade();
    gesture.connect_drag_end(move |_, _, _| {
        if let Some(window) = weak_window.upgrade() {
            restore_keyboard(&window);
        }
        MOTION.set(Motion {
            pressed: false,
            ..MOTION.get()
        });
    });
    window.connect_unmap(move |window| {
        if let Some(surface) = window.window() {
            unsafe { overlay_watch_pointer(surface.as_ptr(), None) };
        }
        gesture.reset();
        end_drag(window, None);
        MOTION.set(Motion::default());
    });
}

fn restore_keyboard(window: &gtk::ApplicationWindow) {
    if window.keyboard_mode() == KeyboardMode::Exclusive {
        window.set_keyboard_mode(KeyboardMode::OnDemand);
    }
}

fn begin_drag(window: &gtk::ApplicationWindow, placement: Placement) {
    // Sway can drop focus on a margin change. On Hyprland switching to
    // exclusive keyboard focus releases held mouse buttons, ending the drag.
    let keep_sway_focus = std::env::var_os("SWAYSOCK").is_some()
        && std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_none();
    let last = Cell::new((0, 0));
    let tick = window.add_tick_callback(move |window, _| {
        let delta = placement.delta(MOTION.get(), None);
        if delta != last.replace(delta) {
            if keep_sway_focus
                && MOTION.get().pressed
                && window.has_toplevel_focus()
                && window.keyboard_mode() == KeyboardMode::OnDemand
            {
                window.set_keyboard_mode(KeyboardMode::Exclusive);
            }
            apply(window, placement, delta);
        }
        gtk::glib::ControlFlow::from(MOTION.get().pressed)
    });
    DRAG.replace(Some((placement, tick)));
}

fn end_drag(window: &gtk::ApplicationWindow, release: Option<(i32, i32)>) {
    if let Some((placement, tick)) = DRAG.take() {
        tick.remove();
        restore_keyboard(window);
        let delta = release.map_or((0, 0), |delta| placement.delta(MOTION.get(), Some(delta)));
        apply(window, placement, delta);
    }
}

fn size_on_axis(size: i32, delta: i32, minimum: i32, offset: i32, screen: i32) -> i32 {
    let available = screen.saturating_sub(offset).max(1);
    size.saturating_add(delta)
        .clamp(minimum.min(available), available)
}

fn apply(window: &gtk::ApplicationWindow, placement: Placement, (dx, dy): (i32, i32)) {
    let Some(monitor) = monitor(window) else {
        return;
    };
    let bounds = monitor.geometry();
    match placement {
        Placement::Move(x, y) => {
            let (width, height) = window.size();
            let (x, y) = clamp_offset(
                x.saturating_add(dx),
                y.saturating_add(dy),
                width,
                height,
                bounds.width(),
                bounds.height(),
            );
            window.set_layer_shell_margin(Edge::Left, x);
            window.set_layer_shell_margin(Edge::Top, y);
        }
        Placement::Resize(width, height) => {
            let width = size_on_axis(
                width,
                dx,
                320,
                window.layer_shell_margin(Edge::Left),
                bounds.width(),
            );
            let height = size_on_axis(
                height,
                dy,
                180,
                window.layer_shell_margin(Edge::Top),
                bounds.height(),
            );
            window.set_size_request(width, height);
            window.resize(1, 1);
        }
    }
}

pub(crate) fn adjust(
    window: &tauri::WebviewWindow,
    action: OverlayAdjustment,
    dx: i32,
    dy: i32,
) -> Result<(), String> {
    let window = window.gtk_window().map_err(|e| e.to_string())?;
    if !window.is_layer_window() {
        return Err("This window does not use Wayland overlay placement".into());
    }
    let current_monitor = monitor(&window).ok_or("No display is available for the overlay")?;
    let (width, height) = window.size();
    let position = Placement::Move(
        window.layer_shell_margin(Edge::Left),
        window.layer_shell_margin(Edge::Top),
    );
    let size = Placement::Resize(width, height);
    match action {
        OverlayAdjustment::Finish => end_drag(&window, Some((dx, dy))),
        OverlayAdjustment::Cancel => end_drag(&window, None),
        _ if DRAG.with_borrow(Option::is_some) => return Ok(()),
        OverlayAdjustment::Move => apply(&window, position, (dx, dy)),
        OverlayAdjustment::Resize => apply(&window, size, (dx, dy)),
        OverlayAdjustment::BeginMove => begin_drag(&window, position),
        OverlayAdjustment::BeginResize => begin_drag(&window, size),
        OverlayAdjustment::NextMonitor => {
            let display = window.display();
            let count = display.n_monitors();
            if count > 1 {
                let current = (0..count)
                    .find(|&i| display.monitor(i).as_ref() == Some(&current_monitor))
                    .unwrap_or(0);
                if let Some(next) = display.monitor((current + 1) % count) {
                    window.set_monitor(&next);
                }
            }
        }
    }
    clamp_position(&window);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{clamp_offset, size_on_axis, Motion, Placement};

    #[test]
    fn move_accumulates_subpixels_and_ignores_local_feedback_even_on_release() {
        let placement = Placement::Move(24, 24);
        let mut motion = Motion {
            pressed: true,
            local: (80., 25.),
            ..Motion::default()
        };
        motion.add(0.25, -0.25);
        motion.add(0.5, -0.5);
        assert_eq!(placement.delta(motion, None), (1, -1));
        motion.add(-0.75, 0.75);
        motion.pressed = false;
        motion.add(100., 100.);
        assert_eq!(placement.delta(motion, Some((80, 25))), (0, 0));
    }

    #[test]
    fn motion_past_the_desktop_edge_does_not_delay_reversal() {
        let mut motion = Motion {
            pressed: true,
            limits: Some(gtk::gdk::Rectangle::new(-96, -44, 1440, 900)),
            ..Motion::default()
        };
        motion.add(-350., 1200.);
        motion.add(140., -120.);
        assert_eq!(motion.relative, Some((44., 736.)));
    }

    #[test]
    fn without_relative_events_only_resize_uses_live_local_offsets() {
        let motion = Motion {
            pressed: true,
            local: (12., -8.),
            ..Motion::default()
        };
        let position = Placement::Move(24, 24);
        let size = Placement::Resize(360, 250);
        assert_eq!(position.delta(motion, None), (0, 0));
        assert_eq!(size.delta(motion, None), (12, -8));
        for placement in [position, size] {
            assert_eq!(placement.delta(motion, Some((14, -9))), (14, -9));
        }
    }

    #[test]
    fn resize_keeps_its_origin_and_fits_even_on_small_outputs() {
        assert_eq!(size_on_axis(435, 100, 320, 954, 1440), 486);
        assert_eq!(size_on_axis(360, i32::MIN, 320, 24, 1280), 320);
        assert_eq!(size_on_axis(250, i32::MAX, 180, 0, 100), 100);
        assert_eq!(size_on_axis(180, -50, 180, 720, 900), 180);
    }

    #[test]
    fn placement_keeps_overlay_reachable_on_small_or_rescaled_outputs() {
        assert_eq!(clamp_offset(1200, 700, 360, 250, 1280, 800), (920, 550));
        assert_eq!(clamp_offset(-20, -10, 360, 250, 1280, 800), (0, 0));
        assert_eq!(clamp_offset(400, 300, 360, 250, 200, 100), (0, 0));
        assert_eq!(
            clamp_offset(i32::MAX, i32::MIN, 360, 250, 1280, 800),
            (920, 0)
        );
    }
}
