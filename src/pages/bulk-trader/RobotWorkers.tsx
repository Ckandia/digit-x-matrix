import React from 'react';

/** Decorative animated robot workers. Pure visual layer — pointer-events none, no logic. */
const RobotWorkers = ({ variant = 'bulk' }: { variant?: 'bulk' | 'ai' }) => (
    <div className={`dm-robots dm-robots--${variant}`} aria-hidden="true">
        {/* Scout – scans the matrix */}
        <svg className="dm-robot dm-robot--scout" viewBox="0 0 64 64" width="64" height="64">
            <circle cx="32" cy="22" r="14" fill="#1b1729" stroke="#7fd4ff" strokeWidth="2.5" />
            <circle cx="26" cy="20" r="3" fill="#7fd4ff" className="dm-robot__eye" />
            <circle cx="38" cy="20" r="3" fill="#7fd4ff" className="dm-robot__eye" />
            <rect x="22" y="36" width="20" height="18" rx="4" fill="#2a2440" stroke="#c5a3ff" strokeWidth="2" />
            <line x1="32" y1="36" x2="32" y2="18" stroke="#ffb86b" strokeWidth="2" className="dm-robot__beam" />
            <circle cx="32" cy="14" r="3" fill="#ffb86b" className="dm-robot__beam-tip" />
        </svg>

        {/* Builder – assembles contracts */}
        <svg className="dm-robot dm-robot--builder" viewBox="0 0 64 64" width="60" height="60">
            <rect x="18" y="14" width="28" height="22" rx="6" fill="#1b1729" stroke="#ffb86b" strokeWidth="2.5" />
            <circle cx="26" cy="24" r="3" fill="#ffb86b" />
            <circle cx="38" cy="24" r="3" fill="#ffb86b" />
            <rect x="24" y="38" width="16" height="14" rx="3" fill="#2a2440" stroke="#7fd4ff" strokeWidth="2" />
            <rect x="10" y="42" width="10" height="6" rx="2" fill="#c5a3ff" className="dm-robot__arm" />
            <rect x="44" y="42" width="10" height="6" rx="2" fill="#c5a3ff" className="dm-robot__arm" />
        </svg>

        {/* Guard – watches risk */}
        <svg className="dm-robot dm-robot--guard" viewBox="0 0 64 64" width="66" height="66">
            <path d="M32 8 L52 18 L52 36 Q52 52 32 58 Q12 52 12 36 L12 18 Z" fill="#1b1729" stroke="#7fd4ff" strokeWidth="2.5" />
            <circle cx="26" cy="28" r="3" fill="#7fd4ff" />
            <circle cx="38" cy="28" r="3" fill="#7fd4ff" />
            <path d="M24 38 Q32 44 40 38" fill="none" stroke="#ffb86b" strokeWidth="2" />
        </svg>

        {/* Runner – moves between panels */}
        <svg className="dm-robot dm-robot--runner" viewBox="0 0 64 64" width="56" height="56">
            <circle cx="32" cy="18" r="12" fill="#1b1729" stroke="#c5a3ff" strokeWidth="2.5" />
            <circle cx="27" cy="16" r="2.5" fill="#c5a3ff" />
            <circle cx="37" cy="16" r="2.5" fill="#c5a3ff" />
            <rect x="24" y="32" width="16" height="16" rx="4" fill="#2a2440" stroke="#ffb86b" strokeWidth="2" />
            <line x1="20" y1="40" x2="12" y2="48" stroke="#7fd4ff" strokeWidth="3" strokeLinecap="round" className="dm-robot__leg" />
            <line x1="44" y1="40" x2="52" y2="48" stroke="#7fd4ff" strokeWidth="3" strokeLinecap="round" className="dm-robot__leg" />
        </svg>

        {/* Supervisor – stands near controls */}
        <svg className="dm-robot dm-robot--supervisor" viewBox="0 0 64 64" width="66" height="66">
            <rect x="16" y="10" width="32" height="26" rx="8" fill="#1b1729" stroke="#ffb86b" strokeWidth="2.5" />
            <circle cx="26" cy="22" r="3.5" fill="#ffb86b" className="dm-robot__eye" />
            <circle cx="38" cy="22" r="3.5" fill="#ffb86b" className="dm-robot__eye" />
            <rect x="22" y="40" width="20" height="16" rx="4" fill="#2a2440" stroke="#7fd4ff" strokeWidth="2" />
            <circle cx="32" cy="6" r="4" fill="#c5a3ff" className="dm-robot__antenna" />
            <line x1="32" y1="10" x2="32" y2="6" stroke="#c5a3ff" strokeWidth="2" />
        </svg>

        {/* Ambient energy lines */}
        <div className="dm-robots__energy dm-robots__energy--1" />
        <div className="dm-robots__energy dm-robots__energy--2" />
        <div className="dm-robots__energy dm-robots__energy--3" />
    </div>
);

export default RobotWorkers;
