import { type FormEvent, useEffect, useRef, useState } from "react";
import {
    fetchGarmothCharacters,
    type GarmothSettings,
    inspectGarmothConsumables,
    loadGarmothSettings,
    saveGarmothApiKey,
    selectGarmothCharacter,
} from "../../api/tauri";
import { Feedback } from "../../components/Feedback/Feedback";
import { FormField } from "../../components/FormField/FormField";
import styles from "./Settings.module.css";

// The API key, upload character, and connection diagnostics load and save on their own, independent of the session.
export function GarmothConnectionSettings() {
    const [settings, setSettings] = useState<GarmothSettings | null>(null);
    const [replacingKey, setReplacingKey] = useState(false);
    const [changingCharacter, setChangingCharacter] = useState(false);
    const [characterIds, setCharacterIds] = useState("");
    const [selectedCharacterId, setSelectedCharacterId] = useState("");
    const [busy, setBusy] = useState<"key" | "characters" | "selection" | "inspection" | null>(null);
    const [includeFieldNames, setIncludeFieldNames] = useState(false);
    const [consumableReport, setConsumableReport] = useState("");
    const [feedbackTarget, setFeedbackTarget] = useState<"key" | "character">("key");
    const [settingsLoading, setSettingsLoading] = useState(true);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");

    const readId = useRef(0);
    function showSettings(loaded: GarmothSettings) {
        setConsumableReport("");
        setSettings(loaded);
        setCharacterIds(loaded.characterIds.join(", "));
        setSelectedCharacterId(loaded.selectedCharacterId?.toString() ?? "");
    }

    // The action already succeeded when its command returned, so a failed reload must not read as a failed save.
    async function reloadAfter(success: string) {
        try {
            showSettings(await loadGarmothSettings());
            setMessage(success);
        } catch (failure) {
            setSettings(null);
            setCharacterIds("");
            setSelectedCharacterId("");
            setConsumableReport("");
            setFeedbackTarget("key");
            setError(`${success} Settings could not be reloaded: ${String(failure)}`);
        }
    }

    async function readSettings() {
        const request = ++readId.current;
        setSettingsLoading(true);
        setError("");
        setFeedbackTarget("key");
        try {
            const loaded = await loadGarmothSettings();
            if (request === readId.current) showSettings(loaded);
        } catch (failure) {
            if (request === readId.current) setError(`Could not load Garmoth settings: ${String(failure)}`);
        } finally {
            if (request === readId.current) setSettingsLoading(false);
        }
    }
    useEffect(() => {
        void readSettings();
    }, []);

    async function saveApiKey(event: FormEvent<HTMLFormElement>) {
        setFeedbackTarget("key");
        event.preventDefault();
        setBusy("key");
        setError("");
        setMessage("");
        const form = event.currentTarget;
        const apiKey = String(new FormData(form).get("apiKey") ?? "");
        try {
            await saveGarmothApiKey(apiKey);
            form.reset();
            setReplacingKey(false);
            await reloadAfter("API key validated and saved locally. Fetch your character builds next.");
        } catch (failure) {
            setError(String(failure));
        } finally {
            setBusy(null);
        }
    }

    async function fetchCharacters() {
        setFeedbackTarget("character");
        setBusy("characters");
        setError("");
        setMessage("");
        try {
            await fetchGarmothCharacters(characterIds);
            await reloadAfter("Character builds fetched. Choose the character to use for uploads.");
        } catch (failure) {
            setError(String(failure));
        } finally {
            setBusy(null);
        }
    }

    async function inspectConsumables() {
        setFeedbackTarget("character");
        setBusy("inspection");
        setError("");
        setMessage("");
        setConsumableReport("");
        try {
            setConsumableReport(await inspectGarmothConsumables(selectedCharacterId, includeFieldNames));
            setMessage("Consumable report ready.");
        } catch (failure) {
            setError(String(failure));
        } finally {
            setBusy(null);
        }
    }

    async function copyConsumableReport() {
        setFeedbackTarget("character");
        setError("");
        setMessage("");
        try {
            await navigator.clipboard.writeText(consumableReport);
            setMessage("Report copied.");
        } catch {
            setError("Could not copy. Select the report and copy it manually.");
        }
    }

    async function saveCharacterSelection() {
        setFeedbackTarget("character");
        setBusy("selection");
        setError("");
        setMessage("");
        try {
            await selectGarmothCharacter(selectedCharacterId);
            await reloadAfter("Upload character saved.");
            setChangingCharacter(false);
        } catch (failure) {
            setError(String(failure));
        } finally {
            setBusy(null);
        }
    }

    const character = settings?.characters.find((item) => item.id === settings.selectedCharacterId);
    const feedback = (message || error) && <Feedback tone={error ? "error" : "success"}>{error || message}</Feedback>;
    return (
        <>
            <section className="panel">
                <div className="panel-heading">
                    <div>
                        <h2>Garmoth</h2>
                    </div>
                    <span className={styles.ConnectionStatus}>
                        {settings
                            ? settings.apiKeyConfigured
                                ? "Configured"
                                : "Not configured"
                            : error
                              ? "Unavailable"
                              : "Loading..."}
                    </span>
                </div>
                <form className={styles.SettingsForm} onSubmit={saveApiKey}>
                    {settings?.apiKeyConfigured && (
                        <div className={styles.Configured}>
                            <span>API key saved on this device</span>
                            <button
                                type="button"
                                className="button"
                                disabled={busy !== null}
                                aria-expanded={replacingKey}
                                onClick={() => setReplacingKey(!replacingKey)}
                            >
                                {replacingKey ? "Cancel replacement" : "Replace key"}
                            </button>
                        </div>
                    )}
                    {settings && (!settings.apiKeyConfigured || replacingKey) && (
                        <>
                            <FormField label="API key">
                                <input
                                    name="apiKey"
                                    disabled={busy !== null || settingsLoading}
                                    type="password"
                                    required
                                    maxLength={512}
                                    autoComplete="off"
                                    spellCheck={false}
                                    placeholder={
                                        settings.apiKeyConfigured ? "Enter a replacement key" : "Garmoth API key"
                                    }
                                />
                            </FormField>
                            <p>The key is validated with Garmoth and saved on this device.</p>
                            <button
                                className={!settings.apiKeyConfigured ? "button primary-button" : "button"}
                                type="submit"
                                disabled={busy !== null || settingsLoading}
                            >
                                {busy === "key" ? "Validating..." : "Validate and save key"}
                            </button>
                        </>
                    )}
                    {feedbackTarget === "key" && feedback}
                    {settings === null && error && (
                        <button
                            type="button"
                            className="button"
                            disabled={settingsLoading}
                            onClick={() => void readSettings()}
                        >
                            Retry settings
                        </button>
                    )}
                </form>
            </section>

            <section className="panel">
                <div className="panel-heading">
                    <div>
                        <h2>Upload character</h2>
                    </div>
                </div>
                <div className={styles.SettingsForm}>
                    {settings && !settings.apiKeyConfigured && (
                        <p className={styles.SetupHint}>Connect your API key first to enable character setup.</p>
                    )}
                    {character && (
                        <div className={styles.Configured}>
                            <span>
                                <strong>{character.name}</strong> · Selected for uploads
                            </span>
                            <button
                                type="button"
                                className="button"
                                aria-expanded={changingCharacter}
                                disabled={busy !== null}
                                onClick={() => {
                                    setChangingCharacter(!changingCharacter);
                                    setSelectedCharacterId(character.id.toString());
                                    setConsumableReport("");
                                }}
                            >
                                {changingCharacter ? "Cancel change" : "Change character"}
                            </button>
                        </div>
                    )}
                    <details className={styles.Diagnostics} open={!character}>
                        <summary>Manage Gear Planner IDs</summary>
                        <div className={styles.SettingsForm}>
                            <FormField label="Gear Planner character IDs">
                                <input
                                    value={characterIds}
                                    disabled={!settings?.apiKeyConfigured || busy !== null}
                                    onChange={(event) => setCharacterIds(event.target.value)}
                                    placeholder="dNTbRAtHn1"
                                />
                            </FormField>
                            <p>
                                Enter the final part of each Garmoth character URL, such as <code>dNTbRAtHn1</code>. You
                                can provide up to 20 comma-separated IDs.
                            </p>
                            <button
                                className="button"
                                type="button"
                                disabled={!settings?.apiKeyConfigured || busy !== null || characterIds.trim() === ""}
                                onClick={fetchCharacters}
                            >
                                {busy === "characters" ? "Fetching..." : "Fetch characters"}
                            </button>
                        </div>
                    </details>
                    {(!character || changingCharacter) && (
                        <>
                            <FormField label="Character used for uploads">
                                <select
                                    value={selectedCharacterId}
                                    disabled={!settings?.characters.length || busy !== null}
                                    onChange={(event) => {
                                        setSelectedCharacterId(event.target.value);
                                        setConsumableReport("");
                                    }}
                                >
                                    <option value="">Select a character</option>
                                    {settings?.characters.map((character) => (
                                        <option key={character.id} value={character.id}>
                                            {character.name} · class {character.classId}
                                            {character.spec ? ` · ${character.spec}` : ""}
                                        </option>
                                    ))}
                                </select>
                            </FormField>
                            <button
                                className={
                                    selectedCharacterId !== "" &&
                                    selectedCharacterId !== (settings?.selectedCharacterId?.toString() ?? "")
                                        ? "button primary-button"
                                        : "button"
                                }
                                type="button"
                                disabled={!selectedCharacterId || busy !== null}
                                onClick={saveCharacterSelection}
                            >
                                {busy === "selection" ? "Saving..." : "Save upload character"}
                            </button>
                        </>
                    )}
                    {feedbackTarget === "character" && feedback}
                    {settings?.consumableDiagnostics && (
                        <details className={styles.Diagnostics}>
                            <summary>Connection diagnostics</summary>
                            <div>
                                <label className={styles.DiagnosticOption}>
                                    <input
                                        type="checkbox"
                                        checked={includeFieldNames}
                                        disabled={busy !== null || settingsLoading}
                                        onChange={(event) => {
                                            setIncludeFieldNames(event.target.checked);
                                            setConsumableReport("");
                                        }}
                                    />
                                    Include response field names
                                </label>
                                {includeFieldNames && (
                                    <p>Field names may contain custom names. Review before sharing.</p>
                                )}
                                <button
                                    className="button"
                                    type="button"
                                    disabled={!settings.apiKeyConfigured || !selectedCharacterId || busy !== null}
                                    onClick={inspectConsumables}
                                >
                                    {busy === "inspection" ? "Inspecting..." : "Inspect consumable data"}
                                </button>
                                {consumableReport && (
                                    <>
                                        <FormField label="Sanitized consumable report">
                                            <textarea
                                                className={styles.DiagnosticReport}
                                                readOnly
                                                rows={12}
                                                value={consumableReport}
                                            />
                                        </FormField>
                                        <button className="button" type="button" onClick={copyConsumableReport}>
                                            Copy report
                                        </button>
                                    </>
                                )}
                            </div>
                        </details>
                    )}
                </div>
            </section>
        </>
    );
}
