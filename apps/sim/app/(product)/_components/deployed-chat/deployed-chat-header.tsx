import { Avatar } from '@sim/emcn/avatar'
import { Wordmark } from '@sim/emcn/brand/wordmark'
import { OverflowText } from '@sim/emcn/overflow-text'
import { SIM_SITE_URL } from '@sim/utils/site'
import styles from '@/app/(product)/_components/deployed-chat/deployed-chat.module.css'
import type { DeployedChatOwner } from '@/app/(product)/_lib/data/deployed-chat/use-deployed-chat'

interface DeployedChatHeaderProps {
  owner: DeployedChatOwner
}

/** Whose chat this is, set as a chat's title is, with Sim's mark across from it. */
export function DeployedChatHeader({ owner: { name, logo } }: DeployedChatHeaderProps) {
  return (
    <header className={styles.header} data-desktop-drag=''>
      <div className={styles.owner}>
        {logo && <Avatar name={name} src={logo} organization decorative />}
        <h1 className={styles.name}>
          <OverflowText text={name}>{name}</OverflowText>
        </h1>
      </div>
      <a
        className={styles.sim}
        href={SIM_SITE_URL}
        target='_blank'
        rel='noopener noreferrer'
        aria-label='Sim home'
      >
        <Wordmark />
      </a>
    </header>
  )
}
