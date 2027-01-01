import { type Dispatch, type FormEvent, useMemo } from "react";
import { type DropTemplate, getGrindSpot, getGrindSpotDrops } from "../data/grindSpots";
import { type GeneralItem, withGeneralItems } from "../domain/itemLists";
import {
    createEntry,
    mergedEntryQuantity,
    type SessionAction,
    type SessionState,
    type Valuation,
} from "../domain/session";
import { useMarketPrices } from "./useMarketPrices";

export function useLiveSession(
    session: SessionState,
    dispatch: Dispatch<SessionAction>,
    databaseLoaded: boolean,
    generalItems: readonly GeneralItem[],
) {
    const spot = getGrindSpot(session.grindSpotId);
    // A stable list lets recognition keep its item lists, and their caches, until the spot or the items change.
    const drops = useMemo(
        () => withGeneralItems(getGrindSpotDrops(session.grindSpotId), generalItems),
        [session.grindSpotId, generalItems],
    );
    const market = useMarketPrices(databaseLoaded, session.region, session.grindSpotId);
    const spotEditable = session.status === "idle" && session.elapsedMs === 0 && session.entries.length === 0;
    const editingDisabled = !databaseLoaded || session.status === "finished";

    function dropPrice(drop: DropTemplate) {
        const match = market.currentMarketPrices.find((price) => price.itemId === drop.marketItemId);
        return { price: match?.basePrice ?? drop.unitPrice, region: match ? market.marketPriceRegion : null };
    }

    function changeRegion(region: SessionState["region"]) {
        if (region === session.region) return;
        market.clearMarketPrices();
        dispatch({ type: "set-region", region });
    }

    function changeGrindSpot(grindSpotId: string) {
        dispatch({ type: "set-grind-spot", grindSpotId });
    }

    function addEntry(name: string, quantity: number, unitPrice: number | null, valuation: Valuation): string | null {
        if (!databaseLoaded) return "Wait for your session to finish loading.";
        if (session.status === "finished") return "This session is finished. Start a new session to add entries.";
        if (
            !name ||
            unitPrice === null ||
            !Number.isSafeInteger(quantity) ||
            quantity <= 0 ||
            unitPrice < 0 ||
            !Number.isSafeInteger(unitPrice)
        )
            return "Enter a name, a positive whole quantity, and a whole silver price of 0 or more.";
        const entry = createEntry(name, quantity, unitPrice, valuation);
        if (!Number.isSafeInteger(mergedEntryQuantity(session.entries, entry)))
            return "The combined quantity is too large. This entry was not added.";
        dispatch({ type: "add-entry", entry });
        return null;
    }

    function startOrResume() {
        const timestamp = Date.now();
        dispatch({ type: session.status === "paused" ? "resume" : "start", now: timestamp });
    }

    function setCompletedHours(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const hours = Number(form.get("hours") || 0);
        const minutes = Number(form.get("minutes") || 0);
        const seconds = Number(form.get("seconds") || 0);
        const elapsedMs = (hours * 3_600 + minutes * 60 + seconds) * 1_000;
        if (!Number.isInteger(hours) || hours < 0) return;
        if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) return;
        if (!Number.isInteger(seconds) || seconds < 0 || seconds > 59) return;
        if (!Number.isSafeInteger(elapsedMs)) return;
        dispatch({ type: "set-elapsed", elapsedMs });
        return elapsedMs;
    }

    return {
        session,
        dispatch,
        databaseLoaded,
        spot,
        drops,
        editingDisabled,
        spotEditable,
        dropPrice,
        changeRegion,
        changeGrindSpot,
        addEntry,
        startOrResume,
        setCompletedHours,
        market,
    };
}

export type LiveSessionController = ReturnType<typeof useLiveSession>;
