import { AuthSkeleton } from '@sim/emcn-auth/loading'
import { AuthStack } from '@sim/emcn-auth/stack'
import {
  AuthLoadingAlternateActions,
  AuthLoadingField,
} from '@/app/(auth)/components/auth-loading-skeleton'

export default function SignupLoading() {
  return (
    <AuthStack>
      <AuthSkeleton shape='title' className='au:w-[100px]' />
      <AuthLoadingField labelWidthClassName='au:w-[40px]' />
      <AuthLoadingField labelWidthClassName='au:w-[40px]' />
      <AuthLoadingField labelWidthClassName='au:w-[64px]' />
      <AuthSkeleton shape='control' className='au:w-full' />
      <AuthLoadingAlternateActions />
      <AuthSkeleton shape='label' className='au:w-[220px]' />
    </AuthStack>
  )
}
