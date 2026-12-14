import React from 'react';
import {AppState, type AppStateStatus} from 'react-native';
import {act, fireEvent, render} from '@testing-library/react-native';
import SubscriberFirstPhone from '../SubscriberFirstPhone';
import {confirmSubscriberEnrollment, recoverSubscriberEnrollment, startSubscriberEnrollment} from '../../../services/journalSubscriberEnrollment';

jest.mock('../SubscriberNoteUpload', () => () => null);
jest.mock('../../common/ThemedText', () => require('react-native').Text);
jest.mock('../../../services/journalSubscriberEnrollment', () => ({
  hasConfirmedSubscriberEnrollment: jest.fn(async () => false), startSubscriberEnrollment: jest.fn(),
  confirmSubscriberEnrollment: jest.fn(), recoverSubscriberEnrollment: jest.fn(),
}));

it('recovers during the restore-only period without offering a new vault or an upload', async () => {
  let change!: (state: AppStateStatus) => void;
  const subscription = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, callback) => {
    change = callback as typeof change;
    return {remove: jest.fn()};
  });
  try {
    const page = render(<SubscriberFirstPhone owner="owner" recoveryOnly />);
    act(() => change('active'));
    expect(page.queryByText('Set up first phone')).toBeNull();
    const code = 'ab'.repeat(32);
    fireEvent.changeText(page.getByLabelText('Saved recovery code'), code);
    fireEvent.press(page.getByText('Recover vault on this phone'));
    await page.findByText('This phone can now open your cloud backups.');
    expect(recoverSubscriberEnrollment).toHaveBeenCalledWith('owner', code);
    expect(page.queryByLabelText('Saved recovery code')).toBeNull();
    expect(page.queryByText('Back up a Session Note')).toBeNull();
  } finally {subscription.mockRestore();}
});

it('hides the code while away and resumes the same first-phone setup when the user returns', async () => {
  const code = '4a'.repeat(32);
  const record = {confirmed: false, challengeId: 'challenge', publicKeyHex: 'key',
    wrapper: {vaultId: 'vault', wrapped: 'envelope', fingerprint: 'digest'}};
  jest.mocked(startSubscriberEnrollment).mockResolvedValue({code, record});
  jest.mocked(confirmSubscriberEnrollment).mockResolvedValue();
  let change!: (state: AppStateStatus) => void;
  const subscription = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, callback) => {
    change = callback as typeof change;
    return {remove: jest.fn()};
  });
  try {
    const page = render(<SubscriberFirstPhone owner="owner" />);
    act(() => change('active'));
    fireEvent.press(page.getByText('Set up first phone'));
    const shown = code.match(/.{4}/g)!.join('-');
    await page.findByText(shown);
    fireEvent.changeText(page.getByLabelText('Saved recovery code'), 'partial');
    act(() => change('background'));
    expect(page.queryByText(shown)).toBeNull();
    act(() => change('active'));
    expect(page.getByText(shown)).toBeTruthy();
    expect(page.getByLabelText('Saved recovery code').props.value).toBe('');
    fireEvent.changeText(page.getByLabelText('Saved recovery code'), shown);
    fireEvent.press(page.getByText('Confirm recovery code'));
    await page.findByText('This phone completed Journal Cloud setup.');
    expect(confirmSubscriberEnrollment).toHaveBeenCalledWith('owner', record, shown);
    expect(page.queryByText(shown)).toBeNull();
  } finally {subscription.mockRestore();}
});
