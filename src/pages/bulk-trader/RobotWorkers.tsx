import React from 'react';

/**
 * Full visual stage for Bulk Trades + AI Trader.
 * Large scanning theater, many robots, digit-radar, running state.
 * pointer-events: none — does not block clicks on real controls.
 */
const RobotWorkers = ({ variant = 'bulk' }: { variant?: 'bulk' | 'ai' }) => (
    <div className={`dm-stage dm-stage--${variant}`} aria-hidden="true">
        {/* Deep background atmosphere */}
        <div className="dm-stage__atmosphere" />
        <div className="dm-stage__grid" />
        <div className="dm-stage__scanline" />
        <div className="dm-stage__scanline dm-stage__scanline--2" />

        {/* Central digit radar (fills middle space) */}
        <div className="dm-radar">
            <div className="dm-radar__ring dm-radar__ring--1" />
            <div className="dm-radar__ring dm-radar__ring--2" />
            <div className="dm-radar__ring dm-radar__ring--3" />
            <div className="dm-radar__sweep" />
            <div className="dm-radar__core">
                <span className="dm-radar__core-label">DIGIT</span>
                <span className="dm-radar__core-sub">MATRIX</span>
            </div>
            {/* Orbiting mini probes */}
            <div className="dm-radar__probe dm-radar__probe--1" />
            <div className="dm-radar__probe dm-radar__probe--2" />
            <div className="dm-radar__probe dm-radar__probe--3" />
            <div className="dm-radar__probe dm-radar__probe--4" />
        </div>

        {/* RUNNING banner theater */}
        <div className="dm-run-banner">
            <div className="dm-run-banner__glow" />
            <div className="dm-run-banner__text">● LIVE RUN</div>
            <div className="dm-run-banner__sub">bots active · scanning · executing</div>
        </div>

        {/* Robot crew */}
        <Bot name="Scanner" role="scout" className="dm-bot--1" color="#5ec8ff" />
        <Bot name="Probe" role="scout" className="dm-bot--2" color="#2fe6a0" />
        <Bot name="Assembler" role="builder" className="dm-bot--3" color="#ff9f43" />
        <Bot name="Guard" role="guard" className="dm-bot--4" color="#5ec8ff" />
        <Bot name="Courier" role="runner" className="dm-bot--5" color="#d580ff" />
        <Bot name="Control" role="supervisor" className="dm-bot--6" color="#ff9f43" />
        <Bot name="Worker" role="mini" className="dm-bot--7" color="#2fe6a0" />
        <Bot name="Worker" role="mini" className="dm-bot--8" color="#d580ff" />
        <Bot name="Worker" role="mini" className="dm-bot--9" color="#5ec8ff" />

        {/* Energy streams */}
        <div className="dm-stream dm-stream--1" />
        <div className="dm-stream dm-stream--2" />
        <div className="dm-stream dm-stream--3" />
        <div className="dm-stream dm-stream--4" />
    </div>
);

const Bot = ({
    name,
    role,
    className,
    color,
}: {
    name: string;
    role: 'scout' | 'builder' | 'guard' | 'runner' | 'supervisor' | 'mini';
    className: string;
    color: string;
}) => (
    <div className={`dm-bot ${className}`} style={{ ['--bot-color' as string]: color }}>
        <svg viewBox="0 0 64 64" className="dm-bot__svg">
            {role === 'guard' ? (
                <path d="M32 6 L54 18 L54 38 Q54 54 32 60 Q10 54 10 38 L10 18 Z" fill="#0e0c18" stroke={color} strokeWidth="2.5" />
            ) : (
                <circle cx="32" cy="22" r="14" fill="#0e0c18" stroke={color} strokeWidth="2.5" />
            )}
            <circle cx="26" cy="20" r="3" fill={color} className="dm-bot__eye" />
            <circle cx="38" cy="20" r="3" fill={color} className="dm-bot__eye" />
            <rect x="22" y="38" width="20" height="16" rx="4" fill="#16122a" stroke={color} strokeWidth="2" />
            {role === 'scout' && (
                <>
                    <line x1="32" y1="38" x2="32" y2="8" stroke={color} strokeWidth="2" className="dm-bot__beam" />
                    <circle cx="32" cy="6" r="3" fill={color} className="dm-bot__beam-tip" />
                </>
            )}
            {role === 'builder' && (
                <>
                    <rect x="6" y="44" width="12" height="6" rx="2" fill={color} className="dm-bot__arm" />
                    <rect x="46" y="44" width="12" height="6" rx="2" fill={color} className="dm-bot__arm" />
                </>
            )}
            {role === 'runner' && (
                <>
                    <line x1="18" y1="50" x2="8" y2="60" stroke={color} strokeWidth="3" strokeLinecap="round" className="dm-bot__leg" />
                    <line x1="46" y1="50" x2="56" y2="60" stroke={color} strokeWidth="3" strokeLinecap="round" className="dm-bot__leg dm-bot__leg--r" />
                </>
            )}
            {role === 'supervisor' && (
                <>
                    <circle cx="32" cy="6" r="4" fill={color} className="dm-bot__antenna" />
                    <line x1="32" y1="10" x2="32" y2="6" stroke={color} strokeWidth="2" />
                </>
            )}
        </svg>
        <span className="dm-bot__name">{name}</span>
    </div>
);

export default RobotWorkers;
