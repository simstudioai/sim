import { encode } from 'uqr'

interface TwoFactorQrCodeProps {
  /** The `otpauth://` URI an authenticator app scans. */
  uri: string
  className?: string
}

/**
 * The authenticator setup URI as a QR code. Dark modules on a light ground in every theme,
 * because authenticator cameras read inverted codes poorly.
 */
export function TwoFactorQrCode({ uri, className }: TwoFactorQrCodeProps) {
  const { size, data } = encode(uri, { ecc: 'M', border: 2 })
  let path = ''
  data.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`
    })
  })

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role='img'
      aria-label='QR code for your authenticator app'
      shapeRendering='crispEdges'
      className={className}
    >
      <rect width={size} height={size} fill='#fff' />
      <path d={path} fill='#000' />
    </svg>
  )
}
