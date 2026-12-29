import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { adjustSessionOverlay } from "../../api/sessionOverlay";

export function useOverlayPlacement(action: "move" | "resize", onError: (error: string) => void) {
    const gesture = useRef<{ id: number; x: number; y: number } | null>(null);
    const [active, setActive] = useState(false);
    const send = (operation: Parameters<typeof adjustSessionOverlay>[0], dx = 0, dy = 0) => {
        void adjustSessionOverlay(operation, dx, dy).catch((error) => onError(String(error)));
    };
    const cancel = () => {
        if (!gesture.current) return;
        send("cancel");
        gesture.current = null;
        setActive(false);
    };
    return {
        active,
        onPointerDown(event: PointerEvent<HTMLButtonElement>) {
            if (event.button !== 0 || !event.isPrimary || gesture.current) return;
            event.preventDefault();
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
            gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
            send(action === "move" ? "beginMove" : "beginResize");
            setActive(true);
        },
        onPointerUp(event: PointerEvent<HTMLButtonElement>) {
            const start = gesture.current;
            if (!start || start.id !== event.pointerId) return;
            gesture.current = null;
            setActive(false);
            if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            send("finish", event.clientX - start.x, event.clientY - start.y);
        },
        onPointerCancel(event: PointerEvent<HTMLButtonElement>) {
            if (gesture.current?.id === event.pointerId) cancel();
        },
        onLostPointerCapture(event: PointerEvent<HTMLButtonElement>) {
            if (gesture.current?.id === event.pointerId) cancel();
        },
        onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
            if (event.key === "Escape") {
                cancel();
                return;
            }
            const step = event.shiftKey ? 64 : 16;
            const delta: Record<string, [number, number]> = {
                ArrowLeft: [-step, 0],
                ArrowRight: [step, 0],
                ArrowUp: [0, -step],
                ArrowDown: [0, step],
            };
            if (delta[event.key]) {
                event.preventDefault();
                if (!gesture.current) send(action, ...delta[event.key]);
            }
        },
    };
}
