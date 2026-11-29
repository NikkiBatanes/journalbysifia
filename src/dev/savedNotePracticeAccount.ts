type Account = {id?: string; email?: string; email_confirmed_at?: string};

export function isSavedNotePracticeAccount(user?: Account | null): boolean {
  return user?.id === 'cec56f15-6a72-428a-bf78-a7ac123b701b'
    && user.email === 'journal-note-pair-qa-55@example.org' && Boolean(user.email_confirmed_at);
}
