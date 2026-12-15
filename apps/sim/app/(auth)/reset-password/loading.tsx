import { AuthSkeleton } from '@sim/emcn-auth/loading'
import { AuthStack } from '@sim/emcn-auth/stack'
import { AuthLoadingField } from '@/app/(auth)/components/auth-loading-skeleton'

export default function ResetPasswordLoading() {
  return (
    <AuthStack>
      <AuthSkeleton shape='title' className='au:w-[160px]' />
      <AuthSkeleton shape='label' className='au:w-[280px]' />
      <AuthLoadingField labelWidthClassName='au:w-[40px]' />
      <AuthSkeleton shape='control' className='au:w-full' />
      <AuthSkeleton shape='label' className='au:w-[120px]' />
    </AuthStack>
  )
}
