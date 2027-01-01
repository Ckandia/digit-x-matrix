import React from 'react';

/**
 * Full animated robot-crew layer for Bulk Trades + AI Trader tabs.
 * Purely visual. pointer-events: none. Fills empty space with workers,
 * scanning beams, and a strong RUNNING theater when a run is active.
 */
const RobotWorkers = ({ variant = 'bulk' }: { variant?: 'bulk' | 'ai' }) => (
    <div className={`dm-stage dm-stage--${variant}`} aria-hidden="true">
        {/* Full-stage scanning grid */}
        <div className="dm-stage__scan-grid" />
        <div className="dm-stage__scan-beam" />

        {/* Ambient particles */}
        <div className="dm-stage__particle dm-stage__particle--1" />
        <div className="dm-stage__particle dm-stage__particle--2" />
        <div className="dm-stage__particle dm-stage__particle--3" />
        <div className="dm-stage__particle dm-stage__particle--4" />
        <div className="dm-stage__particle dm-stage__particle--5" />
        <div className="dm-stage__particle dm-stage__particle--6" />

        {/* ===== ROBOT CREW ===== */}

        {/* Scout A – top left, scanning digits */}
        <div className="dm-bot dm-bot--scout-a">
            <svg viewBox="0 0 80 80" width="72" height="72">
                <circle cx="40" cy="28" r="18" fill="#12101c" stroke="#5ec8ff" strokeWidth="3" />
                <circle cx="33" cy="26" r="4" fill="#5ec8ff" className="dm-bot__eye" />
                <circle cx="47" cy="26" r="4" fill="#5ec8ff" className="dm-bot__eye" />
                <rect x="28" y="48" width="24" height="20" rx="5" fill="#1a1628" stroke="#d580ff" strokeWidth="2.5" />
                <line x1="40" y1="48" x2="40" y2="12" stroke="#ff9f43" strokeWidth="2.5" className="dm-bot__beam" />
                <circle cx="40" cy="10" r="4" fill="#ff9f43" className="dm-bot__beam-tip" />
                <text x="40" y="76" textAnchor="middle" fill="#5ec8ff" fontSize="9" fontFamily="monospace">SCAN</text>
            </svg>
            <div className="dm-bot__label">Scanner</div>
        </div>

        {/* Scout B – mid right */}
        <div className="dm-bot dm-bot--scout-b">
            <svg viewBox="0 0 80 80" width="64" height="64">
                <circle cx="40" cy="28" r="16" fill="#12101c" stroke="#2fe6a0" strokeWidth="3" />
                <circle cx="34" cy="26" r="3.5" fill="#2fe6a0" className="dm-bot__eye" />
                <circle cx="46" cy="26" r="3.5" fill="#2fe6a0" className="dm-bot__eye" />
                <rect x="30" y="46" width="20" height="18" rx="4" fill="#1a1628" stroke="#5ec8ff" strokeWidth="2" />
                <line x1="40" y1="46" x2="40" y2="14" stroke="#2fe6a0" strokeWidth="2" className="dm-bot__beam" />
                <circle cx="40" cy="12" r="3.5" fill="#2fe6a0" />
            </svg>
            <div className="dm-bot__label">Digit Probe</div>
        </div>

        {/* Builder – assembles baskets / contracts */}
        <div className="dm-bot dm-bot--builder">
            <svg viewBox="0 0 80 80" width="70" height="70">
                <rect x="22" y="16" width="36" height="28" rx="8" fill="#12101c" stroke="#ff9f43" strokeWidth="3" />
                <circle cx="32" cy="28" r="4" fill="#ff9f43" className="dm-bot__eye" />
                <circle cx="48" cy="28" r="4" fill="#ff9f43" className="dm-bot__eye" />
                <rect x="30" y="48" width="20" height="18" rx="4" fill="#1a1628" stroke="#d580ff" strokeWidth="2.5" />
                <rect x="8" y="52" width="14" height="8" rx="3" fill="#5ec8ff" className="dm-bot__arm-l" />
                <rect x="58" y="52" width="14" height="8" rx="3" fill="#5ec8ff" className="dm-bot__arm-r" />
                <rect x="26" y="8" width="10" height="6" rx="2" fill="#d580ff" className="dm-bot__block" />
                <rect x="44" y="6" width="10" height="6" rx="2" fill="#2fe6a0" className="dm-bot__block" />
            </svg>
            <div className="dm-bot__label">Assembler</div>
        </div>

        {/* Guard – risk / stop-loss */}
        <div className="dm-bot dm-bot--guard">
            <svg viewBox="0 0 80 80" width="68" height="68">
                <path d="M40 8 L62 22 L62 44 Q62 62 40 70 Q18 62 18 44 L18 22 Z" fill="#12101c" stroke="#5ec8ff" strokeWidth="3" />
                <circle cx="33" cy="34" r="4" fill="#5ec8ff" className="dm-bot__eye" />
                <circle cx="47" cy="34" r="4" fill="#5ec8ff" className="dm-bot__eye" />
                <path d="M30 46 Q40 54 50 46" fill="none" stroke="#ff9f43" strokeWidth="2.5" />
                <circle cx="40" cy="22" r="5" fill="none" stroke="#2fe6a0" strokeWidth="2" className="dm-bot__shield" />
            </svg>
            <div className="dm-bot__label">Risk Guard</div>
        </div>

        {/* Runner – moves across the floor */}
        <div className="dm-bot dm-bot--runner">
            <svg viewBox="0 0 80 80" width="62" height="62">
                <circle cx="40" cy="22" r="14" fill="#12101c" stroke="#d580ff" strokeWidth="3" />
                <circle cx="35" cy="20" r="3" fill="#d580ff" className="dm-bot__eye" />
                <circle cx="45" cy="20" r="3" fill="#d580ff" className="dm-bot__eye" />
                <rect x="30" y="40" width="20" height="18" rx="5" fill="#1a1628" stroke="#ff9f43" strokeWidth="2.5" />
                <line x1="24" y1="50" x2="14" y2="62" stroke="#5ec8ff" strokeWidth="4" strokeLinecap="round" className="dm-bot__leg-l" />
                <line x1="56" y1="50" x2="66" y2="62" stroke="#5ec8ff" strokeWidth="4" strokeLinecap="round" className="dm-bot__leg-r" />
            </svg>
            <div className="dm-bot__label">Courier</div>
        </div>

        {/* Supervisor – near the trading panel */}
        <div className="dm-bot dm-bot--supervisor">
            <svg viewBox="0 0 80 80" width="76" height="76">
                <rect x="20" y="14" width="40" height="32" rx="10" fill="#12101c" stroke="#ff9f43" strokeWidth="3" />
                <circle cx="32" cy="28" r="5" fill="#ff9f43" className="dm-bot__eye" />
                <circle cx="48" cy="28" r="5" fill="#ff9f43" className="dm-bot__eye" />
                <rect x="28" y="50" width="24" height="18" rx="5" fill="#1a1628" stroke="#5ec8ff" strokeWidth="2.5" />
                <circle cx="40" cy="8" r="5" fill="#d580ff" className="dm-bot__antenna" />
                <line x1="40" y1="14" x2="40" y2="8" stroke="#d580ff" strokeWidth="2.5" />
                <text x="40" y="78" textAnchor="middle" fill="#ff9f43" fontSize="9" fontFamily="monospace">CTRL</text>
            </svg>
            <div className="dm-bot__label">Supervisor</div>
        </div>

        {/* Extra small workers for density */}
        <div className="dm-bot dm-bot--mini-a">
            <svg viewBox="0 0 48 48" width="40" height="40">
                <circle cx="24" cy="16" r="10" fill="#12101c" stroke="#2fe6a0" strokeWidth="2" />
                <circle cx="20" cy="15" r="2" fill="#2fe6a0" />
                <circle cx="28" cy="15" r="2" fill="#2fe6a0" />
                <rect x="16" y="28" width="16" height="12" rx="3" fill="#1a1628" stroke="#5ec8ff" strokeWidth="1.5" />
            </svg>
        </div>
        <div className="dm-bot dm-bot--mini-b">
            <svg viewBox="0 0 48 48" width="36" height="36">
                <circle cx="24" cy="16" r="9" fill="#12101c" stroke="#d580ff" strokeWidth="2" />
                <circle cx="20" cy="15" r="2" fill="#d580ff" />
                <circle cx="28" cy="15" r="2" fill="#d580ff" />
                <rect x="17" y="28" width="14" height="11" rx="3" fill="#1a1628" stroke="#ff9f43" strokeWidth="1.5" />
            </svg>
        </div>
        <div className="dm-bot dm-bot--mini-c">
            <svg viewBox="0 0 48 48" width="38" height="38">
                <circle cx="24" cy="16" r="9" fill="#12101c" stroke="#5ec8ff" strokeWidth="2" />
                <circle cx="20" cy="15" r="2" fill="#5ec8ff" />
                <circle cx="28" cy="15" r="2" fill="#5ec8ff" />
                <rect x="17" y="28" width="14" height="11" rx="3" fill="#1a1628" stroke="#2fe6a0" strokeWidth="1.5" />
            </svg>
        </div>

        {/* Running theater – only visible / intense when parent has .is-running */}
        <div className="dm-running-theater">
            <div className="dm-running-theater__ring dm-running-theater__ring--1" />
            <div className="dm-running-theater__ring dm-running-theater__ring--2" />
            <div className="dm-running-theater__ring dm-running-theater__ring--3" />
            <div className="dm-running-theater__label">RUNNING</div>
            <div className="dm-running-theater__pulse" />
        </div>

        {/* Energy highways */}
        <div className="dm-stage__highway dm-stage__highway--1" />
        <div className="dm-stage__highway dm-stage__highway--2" />
        <div className="dm-stage__highway dm-stage__highway--3" />
    </div>
);

export default RobotWorkers;
