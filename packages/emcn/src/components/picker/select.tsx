'use client'

import { Fragment, useState } from 'react'
import { Select as BaseSelect } from '@base-ui/react/select'
import { FieldFrame, type FieldFrameProps } from '#emcn/components/field/frame'
import type { ControlProps } from '#emcn/components/field/inputs'
import { Icon } from '#emcn/components/icon/icon'
import popup from '#emcn/components/menu/popup.shared.module.css'
import { OverflowText } from '#emcn/components/overflow-text/overflow-text'
import picker from '#emcn/components/picker/picker.module.css'
import type { PickerOption } from '#emcn/components/picker/search-popup'
import { usePickerValue } from '#emcn/components/picker/use-picker-value'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'
import { Tooltip } from '#emcn/components/tooltip/tooltip'
import { registry } from '#emcn/styles/registry'

const optionValue = (option: { value: string }) => option.value

interface SelectProps<Value extends string = string> extends ControlProps {
  /** Controlled selection, where `null` holds nothing and shows the placeholder. */
  value?: Value | null
  /** Shown in secondary ink while nothing is selected. */
  placeholder?: string
  onValueChange?: (value: Value) => void
  options: readonly (Exclude<PickerOption, string> & { value: Value })[]
  disabledReason?: string
  field?: Omit<FieldFrameProps, 'label' | 'id' | 'children' | 'labelRender'>
}

export function Select<Value extends string = string>({
  id,
  label,
  name,
  options,
  value,
  onValueChange,
  defaultValue,
  placeholder,
  disabled,
  disabledReason,
  invalid,
  describedBy,
  field,
}: SelectProps<Value>) {
  const valueEdges = useScrollEdges<HTMLSpanElement>('horizontal')
  const scrollRef = useScrollEdges<HTMLDivElement>()
  const selection = usePickerValue(options, optionValue, defaultValue)
  /** With a placeholder, nothing reads as chosen until the viewer picks, instead of the first option. */
  const [picked, setPicked] = useState(false)
  const unchosen = placeholder !== undefined && defaultValue === undefined && !picked
  const trigger = (
    <BaseSelect.Trigger
      id={id}
      ref={selection.trigger}
      aria-label={label}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      className={picker.trigger}
      data-type='T043'
    >
      <BaseSelect.Value ref={valueEdges} className={picker.value} placeholder={placeholder} />
      <Icon name='I051' />
    </BaseSelect.Trigger>
  )
  const control =
    disabled && disabledReason ? (
      <Tooltip label={disabledReason} disabledControl>
        {trigger}
      </Tooltip>
    ) : (
      trigger
    )
  return (
    <BaseSelect.Root
      items={options}
      name={name}
      value={value === undefined ? (unchosen ? null : selection.value) : value}
      onValueChange={(value) => {
        setPicked(true)
        selection.setValue(value)
        if (value !== null) onValueChange?.(value as Value)
      }}
      disabled={disabled || options.length === 0}
      modal={false}
    >
      {field ? (
        <FieldFrame
          id={id}
          label={label}
          count={field.count}
          optional={field.optional}
          error={field.error}
          hint={field.hint}
          labelHidden={field.labelHidden}
          labelRender={<BaseSelect.Label />}
        >
          {control}
        </FieldFrame>
      ) : (
        control
      )}
      {selection.container && (
        <BaseSelect.Portal container={selection.container}>
          <BaseSelect.Positioner
            align='start'
            sideOffset={registry.offsetPopup}
            alignItemWithTrigger={false}
            positionMethod='fixed'
            className={popup.anchorWidth}
          >
            <BaseSelect.Popup
              aria-label={label}
              className={popup.popup}
              data-material='floating'
              data-elevation='menu'
            >
              <BaseSelect.List ref={scrollRef} className={popup.list}>
                {options.map((option) => {
                  const { value, label: text, leading, disabled, disabledReason } = option
                  const item = (
                    <BaseSelect.Item
                      value={value}
                      disabled={disabled}
                      className={popup.item}
                      data-type='T043'
                    >
                      {leading}
                      <BaseSelect.ItemText className={popup.label}>
                        <OverflowText text={text} />
                      </BaseSelect.ItemText>
                      <BaseSelect.ItemIndicator className={popup.indicator}>
                        <Icon name='I072' />
                      </BaseSelect.ItemIndicator>
                    </BaseSelect.Item>
                  )
                  return (
                    <Fragment key={value}>
                      {option.separatorBefore && (
                        <BaseSelect.Separator className={popup.separator} />
                      )}
                      {disabled && disabledReason ? (
                        <Tooltip label={disabledReason}>{item}</Tooltip>
                      ) : (
                        item
                      )}
                    </Fragment>
                  )
                })}
              </BaseSelect.List>
            </BaseSelect.Popup>
          </BaseSelect.Positioner>
        </BaseSelect.Portal>
      )}
    </BaseSelect.Root>
  )
}
