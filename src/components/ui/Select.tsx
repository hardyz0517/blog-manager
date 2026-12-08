import * as RadixSelect from '@radix-ui/react-select'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'
import { useId, type ReactNode } from 'react'

type Option<T extends string> = { value: T; label: string; title?: string; disabled?: boolean }
type SelectProps<T extends string> = {
  label: string
  value: T
  options: readonly Option<T>[]
  onChange: (value: T) => void
  disabled?: boolean
  id?: string
  title?: string
  icon?: ReactNode
}

// Radix reserves the empty string for a placeholder. A prefix also lets callers
// use an empty string as an ordinary option value, such as the root directory.
const optionKey = (value: string) => `option:${value}`

export function Select<T extends string>({ label, value, options, onChange, disabled, id, title, icon }: SelectProps<T>) {
  return <RadixSelect.Root value={optionKey(value)} disabled={disabled} onValueChange={key => {
    const choice = options.find(option => optionKey(option.value) === key)
    if (choice) onChange(choice.value)
  }}>
    <RadixSelect.Trigger id={id} aria-label={label} title={title} className="select-trigger">
      {icon}
      <span className="select-value"><RadixSelect.Value /></span>
      <RadixSelect.Icon asChild><ChevronDown size={15} className="select-chevron" aria-hidden /></RadixSelect.Icon>
    </RadixSelect.Trigger>
    <RadixSelect.Portal>
      <RadixSelect.Content className="select-popup" position="popper" align="start" sideOffset={5} collisionPadding={10}>
        <RadixSelect.ScrollUpButton className="select-scroll"><ChevronUp size={14} /></RadixSelect.ScrollUpButton>
        <RadixSelect.Viewport className="select-options">
          {options.map(option => <RadixSelect.Item key={option.value} value={optionKey(option.value)}
            disabled={option.disabled} title={option.title} className="select-option">
            <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
            <RadixSelect.ItemIndicator className="select-check"><Check size={15} /></RadixSelect.ItemIndicator>
          </RadixSelect.Item>)}
        </RadixSelect.Viewport>
        <RadixSelect.ScrollDownButton className="select-scroll"><ChevronDown size={14} /></RadixSelect.ScrollDownButton>
      </RadixSelect.Content>
    </RadixSelect.Portal>
  </RadixSelect.Root>
}

export function SelectField<T extends string>(props: Omit<SelectProps<T>, 'id'>) {
  const id = useId()
  return <div className="field">
    <label htmlFor={id}>{props.label}</label>
    <Select {...props} id={id} />
  </div>
}
