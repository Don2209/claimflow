import { zodResolver } from '@hookform/resolvers/zod';
import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/Button';
import { Container } from '@/components/Container';
import { FormNotice, SelectField, TextAreaField, TextField } from '@/components/FormFields';
import { Placeholder, showPlaceholders } from '@/components/Placeholder';
import { demoPage as page } from '@/content/booking';
import { contact, ctas, placeholderText, ui } from '@/content/site';
import { cn } from '@/lib/cn';
import { submitForm, type FormKind } from '@/lib/forms';

const schema = z.object({
  name: z.string().trim().min(2, page.form.errors.name),
  email: z.string().trim().email(page.form.errors.email),
  phone: z.string().trim().optional(),
  company: z.string().trim().min(2, page.form.errors.company),
  role: z.string().trim().min(2, page.form.errors.role),
  country: z.string().trim().min(2, page.form.errors.country),
  preferredDate: z.string().min(1, page.form.errors.date),
  timeWindow: z.string().min(1, page.form.errors.timeWindow),
  message: z.string().trim().optional(),
  website: z.string().optional(), // honeypot
});

type BookingValues = z.infer<typeof schema>;
const kinds: { kind: FormKind; label: string }[] = [
  { kind: 'demo-request', label: ctas.demo.label },
  { kind: 'pilot-application', label: ctas.pilot.label },
];

type Status = 'idle' | 'success' | 'email' | 'error';

function BookingForm() {
  const [status, setStatus] = useState<Status>('idle');
  const [kind, setKind] = useState<FormKind>('demo-request');
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<BookingValues>({ resolver: zodResolver(schema) });
  const copy = page.form;

  // The pilot section links to #join, and every other button to #book.
  useEffect(() => {
    const follow = () => {
      if (window.location.hash === '#join') setKind('pilot-application');
      if (window.location.hash === '#book') setKind('demo-request');
    };
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);

  useEffect(() => {
    if (status === 'success') reset();
  }, [status, reset]);

  const onSubmit = async ({ website, ...values }: BookingValues) => {
    try {
      const result = website ? 'sent' : await submitForm(kind, values);
      setStatus(result === 'email' ? 'email' : 'success');
    } catch {
      setStatus('error');
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="grid gap-5 sm:grid-cols-2">
      <fieldset className="sm:col-span-2">
        <legend className="sr-only">{page.form.title}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {kinds.map((item) => (
            <label
              key={item.kind}
              className={cn(
                'relative flex min-h-12 cursor-pointer items-center justify-center rounded-full border border-line px-4 py-2 text-center text-small font-medium focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent',
                item.kind === kind ? 'bg-fg text-canvas' : 'hover:underline',
              )}
            >
              <input
                type="radio"
                name="kind"
                value={item.kind}
                checked={item.kind === kind}
                onChange={() => setKind(item.kind)}
                className="absolute inset-0 cursor-pointer opacity-0"
              />
              {item.label}
            </label>
          ))}
        </div>
      </fieldset>
      <TextField
        label={page.form.labels.name}
        required
        autoComplete="name"
        error={errors.name?.message}
        {...register('name')}
      />
      <TextField
        label={page.form.labels.email}
        required
        type="email"
        autoComplete="email"
        error={errors.email?.message}
        {...register('email')}
      />
      <TextField
        label={page.form.labels.phone}
        type="tel"
        autoComplete="tel"
        error={errors.phone?.message}
        {...register('phone')}
      />
      <TextField
        label={page.form.labels.company}
        required
        autoComplete="organization"
        error={errors.company?.message}
        {...register('company')}
      />
      <TextField
        label={page.form.labels.role}
        required
        autoComplete="organization-title"
        error={errors.role?.message}
        {...register('role')}
      />
      <TextField
        label={page.form.labels.country}
        required
        autoComplete="country-name"
        error={errors.country?.message}
        {...register('country')}
      />
      <TextField
        label={page.form.labels.date}
        required
        type="date"
        error={errors.preferredDate?.message}
        {...register('preferredDate')}
      />
      <SelectField
        label={page.form.labels.timeWindow}
        required
        options={copy.timeWindows}
        error={errors.timeWindow?.message}
        {...register('timeWindow')}
      />
      <p className="-mt-2 text-caption text-muted sm:col-span-2">{copy.timezoneNote}</p>
      <TextAreaField
        label={page.form.labels.message}
        className="sm:col-span-2"
        error={errors.message?.message}
        {...register('message')}
      />
      <div aria-hidden="true" className="absolute -left-[9999px] size-px overflow-hidden">
        <label>
          Leave this field empty
          <input type="text" tabIndex={-1} autoComplete="off" {...register('website')} />
        </label>
      </div>
      <div className="space-y-4 sm:col-span-2">
        {status === 'success' && <FormNotice tone="ok" title={copy.successBody} />}
        {status === 'email' && (
          <FormNotice tone="ok" title={ui.emailTitle}>
            {ui.emailBody}{' '}
            <a className="underline" href={`mailto:${contact.email}`}>
              {contact.email}
            </a>
          </FormNotice>
        )}
        {status === 'error' && (
          <FormNotice tone="danger" title={copy.errorTitle}>
            {copy.errorBody}{' '}
            <a className="underline" href={`mailto:${contact.email}`}>
              {contact.email}
            </a>
            .
          </FormNotice>
        )}
        <Button type="submit" size="lg" disabled={isSubmitting} className="max-sm:w-full">
          {isSubmitting
            ? copy.submitting
            : kind === 'pilot-application'
              ? ctas.pilot.label
              : copy.submit}
        </Button>
        <p className="text-caption text-muted">{copy.consent}</p>
      </div>
    </form>
  );
}

/** The end of the page: one form for a demo or a place in the pilot. */
export function Booking() {
  return (
    <section id="book" aria-labelledby="book-title" className="ink py-section">
      <span id="join" aria-hidden="true" className="block -translate-y-12" />
      <Container className="grid gap-12 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-16">
        <div>
          <h2 id="book-title" className="text-display-lg">
            {page.title}
          </h2>
          <p className="mt-5 text-lead text-muted">{page.lead}</p>
          <p className="mt-3 font-medium">{page.replyLine}</p>

          <h3 className="mt-10 text-display-sm">{page.expect.title}</h3>
          <ul className="mt-3 space-y-2.5">
            {page.expect.items.map((item) => (
              <li key={item} className="flex items-start gap-2.5">
                <Check
                  aria-hidden="true"
                  strokeWidth={3}
                  className="mt-1 size-4 shrink-0 text-ok"
                />
                {item}
              </li>
            ))}
          </ul>

          <h3 className="mt-10 text-display-sm">{page.direct.title}</h3>
          <dl className="mt-3 space-y-3">
            <div>
              <dt className="text-small text-muted">{page.direct.email}</dt>
              <dd>
                <a className="text-link" href={`mailto:${contact.email}`}>
                  {contact.email}
                </a>
              </dd>
            </div>
            {(contact.phone || showPlaceholders) && (
              <div>
                <dt className="text-small text-muted">{page.direct.phone}</dt>
                <dd className="mt-0.5">
                  {contact.phone || <Placeholder>{placeholderText.phone}</Placeholder>}
                </dd>
              </div>
            )}
            {(contact.postalAddress || showPlaceholders) && (
              <div>
                <dt className="text-small text-muted">{page.direct.address}</dt>
                <dd className="mt-0.5">
                  {contact.postalAddress || (
                    <Placeholder>{placeholderText.postalAddress}</Placeholder>
                  )}
                </dd>
              </div>
            )}
          </dl>
        </div>
        <div className="daylight self-start rounded-3xl bg-canvas p-5 text-fg sm:p-8">
          <h3 className="mb-6 text-display-sm">{page.form.title}</h3>
          <BookingForm />
        </div>
      </Container>
    </section>
  );
}
