// Small inline icons (stroke = currentColor), so the toolbar needs no icon font or image files.
import type { ReactNode } from 'react';
type IconProps = { size?: number };

function Svg({ size = 16, children }: IconProps & { children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
  );
}

export const SearchIcon = (p: IconProps) => <Svg {...p}><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></Svg>;
export const PlusIcon = (p: IconProps) => <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>;
export const CloseIcon = (p: IconProps) => <Svg {...p}><path d="M6 6l12 12M18 6 6 18" /></Svg>;
export const SyncIcon = (p: IconProps) => <Svg {...p}><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" /><path d="M4 4v4h4" /><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" /><path d="M20 20v-4h-4" /></Svg>;
export const ShareIcon = (p: IconProps) => <Svg {...p}><path d="M12 15V4" /><path d="m8 8 4-4 4 4" /><path d="M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" /></Svg>;
export const ChartIcon = (p: IconProps) => <Svg {...p}><path d="M4 19h16" /><path d="M7 15V9M7 9V6" /><rect x="5.5" y="9" width="3" height="5" rx="0.5" /><path d="M12 13V5" /><rect x="10.5" y="7" width="3" height="4" rx="0.5" /><path d="M17 16v-6" /><rect x="15.5" y="11" width="3" height="3" rx="0.5" /></Svg>;
export const ScanIcon = (p: IconProps) => <Svg {...p}><path d="M4 6h16M4 12h10M4 18h7" /><circle cx="17.5" cy="16.5" r="2.5" /><path d="m21 20-1.7-1.7" /></Svg>;
export const GearIcon = (p: IconProps) => <Svg {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></Svg>;
export const DownloadIcon = (p: IconProps) => <Svg {...p}><path d="M12 4v11" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" /></Svg>;
export const ChevronDownIcon = (p: IconProps) => <Svg {...p}><path d="m6 9 6 6 6-6" /></Svg>;
export const AlertIcon = (p: IconProps) => <Svg {...p}><path d="M12 3 2 20h20L12 3z" /><path d="M12 10v4M12 17h.01" /></Svg>;
export const ResetIcon = (p: IconProps) => <Svg {...p}><path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.7" /><path d="M4 4v4.7h4.7" /></Svg>;
export const FxIcon = (p: IconProps) => <Svg {...p}><path d="M10 4.5c-2 0-2.6 1.2-3 3.3L5.3 19c-.3 1.6-1 2.2-2.3 2.2" /><path d="M4.5 10h6" /><path d="m13 10 6 8M19 10l-6 8" /></Svg>;
export const EyeIcon = (p: IconProps) => <Svg {...p}><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" /><circle cx="12" cy="12" r="2.8" /></Svg>;
export const EyeOffIcon = (p: IconProps) => <Svg {...p}><path d="M9.9 5.7A10 10 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a17 17 0 0 1-2.9 3.7M6.6 6.7C3.7 8.4 2 12 2 12s3.6 6.5 10 6.5a9.6 9.6 0 0 0 5.4-1.6" /><path d="M9.9 9.9a2.8 2.8 0 0 0 4 4" /><path d="m3 3 18 18" /></Svg>;
export const CursorIcon = (p: IconProps) => <Svg {...p}><path d="M5 3l14 7.5-6.2 1.6L10 18.5 5 3z" /></Svg>;
export const TrendLineIcon = (p: IconProps) => <Svg {...p}><path d="M5 19 19 5" /><circle cx="5" cy="19" r="1.8" /><circle cx="19" cy="5" r="1.8" /></Svg>;
export const RayIcon = (p: IconProps) => <Svg {...p}><path d="M5 19 22 4" /><circle cx="5" cy="19" r="1.8" /><circle cx="12" cy="12.8" r="1.8" /></Svg>;
export const HLineIcon = (p: IconProps) => <Svg {...p}><path d="M2 12h20" /><circle cx="12" cy="12" r="1.8" /></Svg>;
export const HRayIcon = (p: IconProps) => <Svg {...p}><path d="M7 12h15" /><circle cx="6" cy="12" r="1.8" /></Svg>;
export const FibIcon = (p: IconProps) => <Svg {...p}><path d="M3 5h18M3 10h18M3 14h18M3 19h18" /><path d="M5 19 19 5" strokeDasharray="2 2" /></Svg>;
export const FibExtIcon = (p: IconProps) => <Svg {...p}><path d="M3 18 8 8l4 6" /><path d="M13 4h8M13 9h8M13 14h8" /></Svg>;
export const RectIcon = (p: IconProps) => <Svg {...p}><rect x="4" y="6" width="16" height="12" rx="1" /></Svg>;
export const RulerIcon = (p: IconProps) => <Svg {...p}><path d="M12 3v18" /><path d="m8 7 4-4 4 4M8 17l4 4 4-4" /><path d="M4 12h3M17 12h3" /></Svg>;
export const MagnetIcon = (p: IconProps) => <Svg {...p}><path d="M6 4v8a6 6 0 0 0 12 0V4" /><path d="M6 8h4M14 8h4M10 4v8a2 2 0 0 0 4 0V4" /></Svg>;
export const TrashIcon = (p: IconProps) => <Svg {...p}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /><path d="M10 11v6M14 11v6" /></Svg>;
export const FunnelIcon = (p: IconProps) => <Svg {...p}><path d="M4 5h16l-6 7.5V19l-4 1.5v-8L4 5z" /></Svg>;
export const FlameIcon = (p: IconProps) => <Svg {...p}><path d="M12 3c.5 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2.2 1.2-3.6 2.5-4.6.2 1.6.9 2.6 2 3.1C11 9 11 5.8 12 3z" /></Svg>;
export const TrendIcon = (p: IconProps) => <Svg {...p}><path d="m3 17 6-6 4 4 8-8" /><path d="M15 7h6v6" /></Svg>;
export const TagIcon = (p: IconProps) => <Svg {...p}><path d="M3 12V4h8l10 10-8 8L3 12z" /><circle cx="7.5" cy="8.5" r="1.3" /></Svg>;
export const CoinsIcon = (p: IconProps) => <Svg {...p}><ellipse cx="9" cy="7" rx="6" ry="3" /><path d="M3 7v5c0 1.7 2.7 3 6 3s6-1.3 6-3V7" /><path d="M9 15v2c0 1.7 2.7 3 6 3s6-1.3 6-3v-5c0-1.6-2.4-2.9-5.5-3" /></Svg>;
export const BuildingIcon = (p: IconProps) => <Svg {...p}><path d="M4 21V5l8-2v18M12 21V9l8 3v9M3 21h18" /><path d="M7 8h2M7 12h2M7 16h2M15 14h2M15 17h2" /></Svg>;
export const BookmarkIcon = (p: IconProps) => <Svg {...p}><path d="M6 3h12v18l-6-4-6 4V3z" /></Svg>;
export const PencilIcon = (p: IconProps) => <Svg {...p}><path d="M4 20h4L19 9l-4-4L4 16v4z" /><path d="m13.5 6.5 4 4" /></Svg>;
export const ColumnsIcon = (p: IconProps) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="1.5" /><path d="M9 4v16M15 4v16" /></Svg>;
export const Layout1Icon = (p: IconProps) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="1.5" /></Svg>;
export const Layout2Icon = (p: IconProps) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="1.5" /><path d="M12 4v16" /></Svg>;
export const Layout4Icon = (p: IconProps) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="1.5" /><path d="M12 4v16M3 12h18" /></Svg>;
export const InfoIcon = (p: IconProps) => <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></Svg>;
export const SectorsIcon = (p: IconProps) => <Svg {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5V12l6 6" /><path d="M12 12H3.5" /></Svg>;
export const FlowIcon = (p: IconProps) => <Svg {...p}><path d="M4 8h13" /><path d="m14 5 3 3-3 3" /><path d="M20 16H7" /><path d="m10 13-3 3 3 3" /></Svg>;
export const PaletteIcon = (p: IconProps) => <Svg {...p}><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.7-.8 1.7-1.6 0-.5-.2-.8-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.7-1.7H16a5 5 0 0 0 5-5C21 6.4 17 3 12 3z" /><circle cx="7.5" cy="11" r="1.2" /><circle cx="10.5" cy="7.2" r="1.2" /><circle cx="15" cy="7.5" r="1.2" /></Svg>;
export const GripIcon = (p: IconProps) => <Svg {...p}><path d="M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01" strokeWidth="2.6" /></Svg>;
export const HistoryIcon = (p: IconProps) => <Svg {...p}><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5" /><path d="M3.5 4v4.5H8" /><path d="M12 7.5V12l3 2" /></Svg>;
export const LockIcon =(p: IconProps) => <Svg {...p}><rect x="5" y="11" width="14" height="9.5" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /><path d="M12 15v2" /></Svg>;
export const ReplayIcon = (p: IconProps) => <Svg {...p}><path d="m11 17-5-5 5-5" /><path d="m18 17-5-5 5-5" /></Svg>;
export const PlayIcon = (p: IconProps) => <Svg {...p}><polygon points="6,4 20,12 6,20" fill="currentColor" stroke="none" /></Svg>;
export const PauseIcon = (p: IconProps) => <Svg {...p}><rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /></Svg>;
export const StepForwardIcon = (p: IconProps) => <Svg {...p}><polygon points="5,5 15,12 5,19" fill="currentColor" stroke="none" /><path d="M18 5v14" strokeWidth={2.2} /></Svg>;
export const ScissorsIcon = (p: IconProps) => <Svg {...p}><circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" /><path d="M8.1 7.8 20 18M8.1 16.2 20 6" /></Svg>;
export const TradeIcon = (p: IconProps) => <Svg {...p}><path d="M4 17 9 12l4 4 7-9" /><path d="M16 7h4v4" /></Svg>;
export const SlidersIcon = (p: IconProps) => <Svg {...p}><path d="M4 6h16M4 12h16M4 18h16" /><circle cx="9" cy="6" r="2" fill="var(--panel)" /><circle cx="15" cy="12" r="2" fill="var(--panel)" /><circle cx="11" cy="18" r="2" fill="var(--panel)" /></Svg>;
export const ListIcon = (p: IconProps) => <Svg {...p}><path d="M8 6h12M8 12h12M8 18h12" /><circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" /><circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" /></Svg>;
export const ChannelIcon = (p: IconProps) => <Svg {...p}><path d="M4 15 16 4M8 20 20 9" /><path d="M6 17.5 18 6.5" strokeDasharray="2 2" /></Svg>;
export const SmcZoneIcon = (p: IconProps) => <Svg {...p}><path d="M20 7H5v10h15" /><path d="M5 12h15" strokeDasharray="2.5 2.5" /></Svg>;
export const LongPosIcon = (p: IconProps) => <Svg {...p}><rect x="4" y="4" width="16" height="9" rx="1" /><rect x="4" y="13" width="16" height="7" rx="1" /><path d="M4 13h16" strokeWidth={2.2} /></Svg>;
export const ShortPosIcon = (p: IconProps) => <Svg {...p}><rect x="4" y="4" width="16" height="7" rx="1" /><rect x="4" y="11" width="16" height="9" rx="1" /><path d="M4 11h16" strokeWidth={2.2} /></Svg>;
export const CompareIcon = (p: IconProps) => <Svg {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 8v8M8 12h8" /></Svg>;
export const LayersIcon = (p: IconProps) => <Svg {...p}><path d="m12 3 9 4.5-9 4.5-9-4.5L12 3z" /><path d="m3 12 9 4.5 9-4.5" /><path d="m3 16.5 9 4.5 9-4.5" /></Svg>;
export const UnlockIcon = (p: IconProps) => <Svg {...p}><rect x="5" y="11" width="14" height="9.5" rx="2" /><path d="M8 11V7.5a4 4 0 0 1 7.6-1.7" /><path d="M12 15v2" /></Svg>;
export const LinkIcon = (p: IconProps) => <Svg {...p}><path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7.1-7.1l-1.2 1.2" /><path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7.1 7.1l1.2-1.2" /></Svg>;
export const CommandIcon = (p: IconProps) => <Svg {...p}><path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z" /></Svg>;
export const OrderbookIcon = (p: IconProps) => <Svg {...p}><path d="M4 6h6M4 10h8M4 14h5M4 18h7" /><path d="M20 6h-5M20 10h-7M20 14h-6M20 18h-4" /><path d="M12 4v16" strokeDasharray="2 2" /></Svg>;
export const BoltIcon = (p: IconProps) => <Svg {...p}><path d="M13 2 4.5 13.5H12L11 22l8.5-11.5H12L13 2z" /></Svg>;
export const JournalIcon = (p: IconProps) => <Svg {...p}><path d="M5 4.5A2.5 2.5 0 0 1 7.5 2H19v17H7.5A2.5 2.5 0 0 0 5 21.5V4.5z" /><path d="M5 19.5A2.5 2.5 0 0 1 7.5 17H19" /><path d="M9 7h6M9 10.5h4" /></Svg>;

/** The Chartwizard logo in its own colours, the same drawing as build/icon.svg (the app icon). */
export const LogoIcon = ({ size = 20 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" rx="14" fill="#131722" />
    <polyline points="10,49 22,38 30,43 44,25" fill="none" stroke="#26a69a" strokeWidth={5.5} strokeLinecap="round" strokeLinejoin="round" />
    <path d="M48 9 Q48 21 60 21 Q48 21 48 33 Q48 21 36 21 Q48 21 48 9 Z" fill="#f7a600" />
    <path d="M19 11 Q19 17 25 17 Q19 17 19 23 Q19 17 13 17 Q19 17 19 11 Z" fill="#2962ff" />
  </svg>
);
