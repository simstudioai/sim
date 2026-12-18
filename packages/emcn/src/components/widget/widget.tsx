import type { ReactNode } from 'react'
import { Button } from '#emcn/components/button/button'
import { Icon, type IconName } from '#emcn/components/icon/icon'
import { Menu, type MenuAction } from '#emcn/components/menu/menu'
import styles from '#emcn/components/widget/widget.module.css'

type WidgetIcon = IconName | { providerId: string }

interface ConnectionPromptProps {
  title: string
  options: readonly {
    label: string
    icon: WidgetIcon
    onConnect?: () => void
    /**
     * Choices behind the option, such as accounts the person already signed in with elsewhere: the
     * button opens them as a menu instead of connecting at once.
     */
    actions?: readonly [MenuAction, ...MenuAction[]]
  }[]
  /** The source's setup guide, offered as Docs before the options. */
  setupGuideUrl?: string
}

/**
 * The connect screen (docs/platform-brief.md L331): a section of centered muted text and one
 * border-shadow button per option, centered on both axes with its rows and columns one gap apart.
 * A widget shows it while its source is not connected; a page shows it where it needs a connection.
 */
export function ConnectionPrompt({ title, options, setupGuideUrl }: ConnectionPromptProps) {
  return (
    <div className={styles.connect}>
      <p className={styles.prompt}>{title}</p>
      <div className={styles.options}>
        {setupGuideUrl && (
          <Button
            variant='outline'
            href={setupGuideUrl}
            target='_blank'
            iconLeft='I082'
            aria-label='Docs (opens in a new tab)'
          >
            Docs
          </Button>
        )}
        {options.map((option) =>
          option.actions ? (
            <Menu
              key={option.label}
              label={option.label}
              icon={option.icon}
              triggerText={option.label}
              triggerVariant='outline'
              triggerSize='default'
              actions={option.actions}
            />
          ) : (
            <Button
              key={option.label}
              variant='outline'
              iconLeft={option.icon}
              disabled={!option.onConnect}
              onClick={option.onConnect}
            >
              {option.label}
            </Button>
          )
        )}
      </div>
    </div>
  )
}

interface WidgetProps {
  label: string
  /** A mark before the title, drawn as a button's icon is (L327). */
  icon?: WidgetIcon
  /** One control on the title line's right, such as a range or an options menu (L327). */
  action?: ReactNode
  /** A figure under the title at the page header's size, such as a period's total (L329). */
  figure?: string
  /** While the source is not connected, a centered prompt with one outline button per option (L321–325). */
  connect?: Omit<ConnectionPromptProps, 'setupGuideUrl'>
  children?: ReactNode
}

function WidgetMark({ icon }: { icon: WidgetIcon }) {
  return typeof icon === 'string' ? <Icon name={icon} /> : <Icon providerId={icon.providerId} />
}

/**
 * A Home widget (docs/platform-brief.md L319–335): a title set like a button's label, an optional
 * action and figure, then its content. The widget's box extends `--padding-control` past the text
 * edge on both sides, as a row's hover does, so its title and its rows' text share one edge.
 */
export function Widget({ label, icon, action, figure, connect, children }: WidgetProps) {
  return (
    <section className={styles.widget} aria-label={label}>
      <header className={styles.header}>
        <div className={styles.heading}>
          <h2 className={styles.title}>
            {icon && (
              <span className={styles.icon}>
                <WidgetMark icon={icon} />
              </span>
            )}
            {label}
          </h2>
          {figure !== undefined && <p className={styles.figure}>{figure}</p>}
        </div>
        {action && <div className={styles.action}>{action}</div>}
      </header>
      {connect ? <ConnectionPrompt title={connect.title} options={connect.options} /> : children}
    </section>
  )
}
