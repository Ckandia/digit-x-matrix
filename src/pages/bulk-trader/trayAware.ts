import { useEffect, useState } from 'react';
import { reaction } from 'mobx';
import { useStore } from '@/hooks/useStore';

/** True while the right-hand tray (Summary / Transactions / Journal) is open: the page then leaves room for it so the tray never covers the trading panel. */
export const useTrayOpen = (): boolean => {
    const { run_panel } = useStore();
    const [open, setOpen] = useState<boolean>(Boolean(run_panel?.is_drawer_open));
    useEffect(() => reaction(() => Boolean(run_panel?.is_drawer_open), setOpen, { fireImmediately: true }), [run_panel]);
    return open;
};
