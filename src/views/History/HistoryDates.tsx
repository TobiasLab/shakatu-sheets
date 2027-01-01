import { formatCalendarDate } from "../../format";
import styles from "./HistoryAnalytics.module.css";

export function historyDateRange(first: number, last: number) {
    const start = formatCalendarDate(first);
    const end = formatCalendarDate(last);
    return start === end ? start : `${start} – ${end}`;
}

export function DateAxis({ first, last }: { first: number; last: number }) {
    const start = formatCalendarDate(first);
    const end = formatCalendarDate(last);
    return (
        <div className={styles.DateAxis} aria-hidden="true">
            <span>{start}</span>
            {start !== end && <span>{end}</span>}
        </div>
    );
}
