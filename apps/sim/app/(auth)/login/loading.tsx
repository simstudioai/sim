import { AuthSkeleton } from '@sim/emcn-auth/loading'
import { AuthStack } from '@sim/emcn-auth/stack'
import {
  AuthLoadingAlternateActions,
  AuthLoadingField,
} from '@/app/(auth)/components/auth-loading-skeleton'

export default function LoginLoading() {
  return (
    <AuthStack>
      <AuthSkeleton shape='title' className='au:w-[80px]' />
      <AuthLoadingField labelWidthClassName='au:w-[40px]' />
      <AuthLoadingField labelWidthClassName='au:w-[64px]' />
      <AuthSkeleton shape='control' className='au:w-full' />
      <AuthLoadingAlternateActions />
      <AuthSkeleton shape='label' className='au:w-[200px]' />
    </AuthStack>
  )
}
