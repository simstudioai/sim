const DECOY_CLASS = 'pointer-events-none absolute -left-[9999px] opacity-0'

/**
 * Off-screen username, password and email inputs that absorb a browser password
 * manager's autofill, so it never writes saved credentials into a form's real
 * fields (a name, an API key, a header value). Render it once, first, inside the
 * form or field group it protects; it is invisible, unfocusable and hidden from
 * assistive tech. Off-screen rather than `display: none`, which autofill skips.
 */
export function AutofillDecoy() {
  return (
    <>
      <input
        type='text'
        name='fakeusernameremembered'
        autoComplete='username'
        aria-hidden='true'
        className={DECOY_CLASS}
        tabIndex={-1}
        readOnly
      />
      <input
        type='password'
        name='fakepasswordremembered'
        autoComplete='current-password'
        aria-hidden='true'
        className={DECOY_CLASS}
        tabIndex={-1}
        readOnly
      />
      <input
        type='email'
        name='fakeemailremembered'
        autoComplete='email'
        aria-hidden='true'
        className={DECOY_CLASS}
        tabIndex={-1}
        readOnly
      />
    </>
  )
}
