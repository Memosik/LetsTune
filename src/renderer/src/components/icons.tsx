import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const
})

export const IconPlug = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M12 22v-5" /><path d="M9 8V2M15 8V2" /><path d="M6 8a6 6 0 0 0 12 0v4a6 6 0 0 1-12 0V8Z" /></svg>
)
export const IconLayers = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="m12 2 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" /></svg>
)
export const IconServer = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01" /></svg>
)
export const IconKey = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><circle cx="8" cy="15" r="4" /><path d="m10.8 12.2 8-8M17 6l2 2M14 9l2 2" /></svg>
)
export const IconSettings = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></svg>
)
export const IconList = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>
)
export const IconShield = ({ size = 38, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /><path d="m9 12 2 2 4-4" /></svg>
)
export const IconPlus = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M12 5v14M5 12h14" /></svg>
)
export const IconEdit = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z" /></svg>
)
export const IconTrash = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" /></svg>
)
export const IconCopy = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
)
export const IconChevron = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="m6 9 6 6 6-6" /></svg>
)
export const IconRefresh = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M21 12a9 9 0 1 1-3-6.7" /><path d="M21 3v6h-6" /></svg>
)
export const IconRoute = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><circle cx="6" cy="19" r="3" /><circle cx="18" cy="5" r="3" /><path d="M9 19h5a4 4 0 0 0 0-8h-4a4 4 0 0 1 0-8h5" /></svg>
)
export const IconSplit = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M6 3v12M6 15l-3-3M6 15l3-3M18 21V9M18 9l-3 3M18 9l3 3M6 9h12v6H6z" /></svg>
)
export const IconDownload = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M12 3v12M7 10l5 5 5-5M4 21h16" /></svg>
)
export const IconUpload = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M12 17V5M7 10l5-5 5 5M4 21h16" /></svg>
)
export const IconQr = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M14 14h3v3h-3zM20 14v3M14 20h3M20 20h.01" /></svg>
)
export const IconGlobe = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18Z" /></svg>
)
export const IconBolt = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" /></svg>
)
export const IconClose = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M18 6 6 18M6 6l12 12" /></svg>
)
export const IconMin = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M5 12h14" /></svg>
)
export const IconMax = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><rect x="5" y="5" width="14" height="14" rx="2" /></svg>
)
export const IconPlay = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="m6 4 14 8-14 8V4Z" /></svg>
)
export const IconStop = ({ size = 18, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><rect x="5" y="5" width="14" height="14" rx="2" /></svg>
)
export const IconCheck = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="m4 12 5 5L20 6" /></svg>
)
export const IconEye = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
)
export const IconEyeOff = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M3 3l18 18" /><path d="M10.6 5.1A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3 3.9M6.6 6.6C3.6 8.5 2 12 2 12s3.5 7 10 7a10.7 10.7 0 0 0 5.4-1.4" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>
)
export const IconWarn = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}><path d="M12 3 2 20h20L12 3Z" /><path d="M12 9v5M12 17h.01" /></svg>
)
