import { AuthSkeleton } from '@sim/emcn-auth/loading'
import { AuthStack } from '@sim/emcn-auth/stack'

export default function TwoFactorLoading() {
  return (
    <AuthStack>
      <AuthSkeleton shape='title' className='au:w-[180px]' />
      <AuthSkeleton shape='label' className='au:w-[300px]' />
      <AuthSkeleton shape='label' className='au:w-[240px]' />
      <AuthSkeleton shape='control' className='au:w-full' />
    </AuthStack>
  )
}
