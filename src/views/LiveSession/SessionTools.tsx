import { useEffect, useId, useRef, useState } from "react";
import { ConsumablePresetPicker } from "../../components/ConsumablePresets/ConsumablePresetPicker";
import { DialogHeader } from "../../components/Dialog/DialogHeader";
import { EntryForm } from "../../components/EntryForm/EntryForm";
import { Icon } from "../../components/Icon/Icon";
import { MarniImport } from "../../components/MarniImport/MarniImport";
import type { LiveSessionController } from "../../hooks/useLiveSession";
import styles from "./LiveSession.module.css";

type ToolProps = { controller: LiveSessionController; visible: boolean };

export function ManualEntry({ controller, visible, fromReview = false }: ToolProps & { fromReview?: boolean }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const [draft, setDraft] = useState(0);
    const title = fromReview ? "Add loot manually" : "Add loot or expense";
    useEffect(() => {
        if (!visible) dialog.current?.close();
    }, [visible]);

    return (
        <>
            <button
                className="button"
                type="button"
                disabled={controller.editingDisabled}
                onClick={() => {
                    const element = dialog.current;
                    if (!element) return;
                    element.showModal();
                    element.scrollTop = 0;
                    element
                        .querySelector<HTMLInputElement>('[data-mode="loot"] input[type="search"], form input')
                        ?.focus();
                }}
            >
                {!fromReview && <Icon name="plus" />}
                {title}
            </button>
            <dialog
                className={`${styles.ToolDialog} ${styles.TopAnchored}`}
                ref={dialog}
                aria-labelledby={titleId}
                onClose={() => {
                    if (fromReview) setDraft((previous) => previous + 1);
                }}
            >
                <DialogHeader
                    titleId={titleId}
                    title={title}
                    closeLabel="Close manual entry"
                    onClose={() => dialog.current?.close()}
                />
                <EntryForm
                    key={`${controller.session.id}:${controller.session.grindSpotId}:${draft}`}
                    {...controller}
                />
            </dialog>
        </>
    );
}

export function SessionTools({ controller, visible }: ToolProps) {
    const importDialog = useRef<HTMLDialogElement>(null);
    const [pending, setPending] = useState(false);
    useEffect(() => {
        if (!visible) importDialog.current?.close();
    }, [visible]);

    return (
        <>
            <div className={styles.EntryTools}>
                <ConsumablePresetPicker
                    session={controller.session}
                    disabled={controller.editingDisabled || !visible}
                    onApply={(entries) => controller.dispatch({ type: "apply-consumables", entries })}
                />
                <ManualEntry controller={controller} visible={visible} />
                {((controller.databaseLoaded && controller.spotEditable) || pending) && (
                    <button
                        className="button"
                        type="button"
                        disabled={controller.editingDisabled}
                        onClick={() => importDialog.current?.showModal()}
                    >
                        <Icon name="upload" />
                        Import Marni screenshot
                    </button>
                )}
            </div>
            <dialog
                className={`${styles.ToolDialog} ${styles.TopAnchored}`}
                ref={importDialog}
                aria-labelledby="import-dialog-title"
            >
                <DialogHeader
                    titleId="import-dialog-title"
                    title="Import Marni screenshot"
                    closeLabel="Close screenshot import"
                    onClose={() => importDialog.current?.close()}
                />
                <MarniImport key={controller.session.id} controller={controller} onPendingChange={setPending} />
            </dialog>
        </>
    );
}
