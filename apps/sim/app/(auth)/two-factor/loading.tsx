import {
  AuthLoadingField,
  AuthLoadingFrame,
  AuthLoadingSkeleton,
} from '@/app/(auth)/components/auth-loading-skeleton'

export default function TwoFactorLoading() {
  return (
    <AuthLoadingFrame>
      <AuthLoadingSkeleton shape='title' className='au:w-[220px]' />
      <AuthLoadingSkeleton shape='label' className='au:w-[280px]' />
      <AuthLoadingField labelWidthClassName='au:w-[120px]' />
      <AuthLoadingSkeleton shape='control' className='au:w-full' />
    </AuthLoadingFrame>
  )
}
