import type { ComponentPropsWithoutRef } from 'react';

type Props = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'value'> & {
  type: 'date' | 'time' | 'datetime-local';
  value: string;
};

export function PhoneDateField({ type, value, ...props }: Props) {
  const [day, clock] = value.split('T');
  const [year, month, date] = day.split('-');
  const formattedDate = year && month && date ? year + '年' + Number(month) + '月' + Number(date) + '日' : '';
  const display = type === 'time' ? value : [formattedDate, clock].filter(Boolean).join(' ');
  return <span className="record-date-field">
    <span className="date-field-value" aria-hidden="true">{display || (type === 'time' ? '选择时间' : '选择日期')}</span>
    <input {...props} type={type} value={value} />
  </span>;
}
