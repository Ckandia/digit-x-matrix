// Bridges Bulk Trader results into the right-hand run-panel tray
// (Summary / Transactions / Journal), so every trade made on the Bulk
// Trades tab also shows up in the tray while/after it runs.
//
// The Bulk Trader engines run outside React and publish through `tradeBus`.
// The tray is fed by the mobx `transactions` store, which expects Deriv
// `TContractInfo`-shaped objects. Raw bulk payloads can miss fields the
// store relies on (`transaction_ids.buy`, `contract_id`, `date_start`,
// `currency`, ...), which made tray entries fail silently or duplicate.
// This bridge normalizes every payload to a safe shape, dedupes by
// contract id, and never throws: a single bad payload is logged to the
// tray's Journal and skipped instead of killing the stream.
import { MessageTypes } from '@/external/bot-skeleton';
import { tradeBus } from './tradeBus';

type TTrayStores = {
    transactions: { onBotContractEvent: (c: never) => void };
    summary_card: { onBotContractEvent: (c: never) => void };
    run_panel: { onBotContractEvent: (c: never) => void; toggleDrawer: (open: boolean) => void };
    journal: { pushMessage: (text: string, kind: string) => void };
};

let stores: TTrayStores | null = null;
let started = false;

/** Called from the Bulk Trader tab (and anywhere else that can mount) to hand the bridge the mobx stores. */
export const registerBulkTrayStores = (s: TTrayStores) => {
    stores = s;
};

const num = (v: unknown): number | undefined => {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
};

/** Coerce anything the bulk engines publish into the shape the tray stores expect. Never throws. */
const normalizeContract = (raw: Record<string, unknown>): Record<string, unknown> | null => {
    try {
        const contract_id = num(raw.contract_id ?? raw.id);
        if (contract_id === undefined) return null;
        const status = raw.status as string | undefined;
        const is_completed = Boolean(raw.is_completed ?? raw.is_sold ?? status === 'won' || status === 'lost');
        const buy_price = num(raw.buy_price) ?? 0;
        const payout = num(raw.payout) ?? num(raw.bid_price) ?? 0;
        const profit = is_completed ? (num(raw.profit) ?? payout - buy_price) : 0;
        return {
            ...raw,
            contract_id,
            transaction_ids: (raw.transaction_ids as { buy?: unknown } | undefined)?.buy
                ? raw.transaction_ids
                : { buy: contract_id },
            is_completed,
            buy_price,
            payout,
            profit,
            currency: raw.currency ?? 'USD',
            underlying: raw.underlying ?? raw.symbol,
            date_start: raw.date_start ?? Math.floor(Date.now() / 1000),
            status: status ?? (is_completed ? 'complete' : 'open'),
        };
    } catch {
        return null;
    }
};

const pushToTray = (c: Record<string, unknown>) => {
    if (!stores) return;
    try {
        stores.transactions.onBotContractEvent(c as never);
    } catch {
        /* keep the stream alive */
    }
    try {
        stores.summary_card.onBotContractEvent(c as never);
    } catch {
        /* optional tab */
    }
    try {
        stores.run_panel.onBotContractEvent(c as never);
    } catch {
        /* optional tab */
    }
};

/** Idempotent: safe to call on every mount of the Bulk Trades tab. */
export const startBulkTrayBridge = () => {
    if (started) return;
    started = true;

    // 1) Raw contract events -> tray stores (normalized + dedup-safe).
    tradeBus.onContract(raw => {
        const c = normalizeContract(raw);
        if (!c) {
            try {
                stores?.journal?.pushMessage('[bulk] skipped tray sync: trade has no contract id', MessageTypes.ERROR);
            } catch {
                /* ignore */
            }
            return;
        }
        pushToTray(c);
    });

    // 2) Safety net: mirror any new normalized rows too, so a result that
    //    only ever reached tradeBus.rows still lands in the tray.
    let seen: unknown[] = [];
    tradeBus.subscribe(() => {
        const { rows } = tradeBus.snapshot();
        rows.forEach(r => {
            if (seen.includes(r)) return;
            const row = r as unknown as Record<string, unknown>;
            const c = normalizeContract({ ...row, contract_id: row.contract_id ?? row.id });
            if (c) pushToTray(c);
        });
        seen = rows;
    });

    // 3) Activity log lines -> the tray's Journal tab.
    tradeBus.onLog((kind, text) => {
        try {
            stores?.journal?.pushMessage(
                text,
                kind === 'error' ? MessageTypes.ERROR : kind === 'success' ? MessageTypes.SUCCESS : MessageTypes.NOTIFY
            );
        } catch {
            /* ignore */
        }
    });
};
