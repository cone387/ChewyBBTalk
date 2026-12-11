import { getPublicSetting } from '../config'

export function BrandMark({ className = 'h-9 w-9', gradientId = 'bbtalk-brand-coral' }: { className?: string; gradientId?: string }) {
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 512 512" fill="none">
      <defs>
        <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FF3D60" />
          <stop offset="52%" stopColor="#FF685B" />
          <stop offset="100%" stopColor="#FF9666" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="112" fill={`url(#${gradientId})`} />
      <path
        fill="#FFFDF7"
        fillRule="evenodd"
        d="M126 134C125 114 138 106 158 104C178 102 192 108 192 128L189 224C206 208 228 198 252 200C304 204 336 244 333 302C330 364 290 407 234 408C212 408 196 403 184 395C176 403 166 408 150 407C131 406 124 395 124 374C123 304 127 210 126 134ZM232 252C204 254 187 278 188 308C189 338 208 358 234 356C262 354 278 331 276 301C274 271 256 250 232 252Z"
      />
      <path d="M314 148L304 182" stroke="#FFFDF7" strokeWidth="16" strokeLinecap="round" />
      <path
        d="M332 208C340 190 352 174 360 176C367 178 368 206 376 206C385 206 399 178 416 170"
        stroke="#FFFDF7"
        strokeWidth="17"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M353 250L389 256" stroke="#FFFDF7" strokeWidth="15" strokeLinecap="round" />
    </svg>
  )
}

export default function AppBrand() {
  return (
    <div className="flex items-center gap-2.5 text-gray-900">
      <BrandMark className="h-9 w-9 shrink-0 drop-shadow-sm" />
      <span className="text-lg font-semibold tracking-tight">{getPublicSetting('VITE_SITE_NAME')}</span>
    </div>
  )
}
