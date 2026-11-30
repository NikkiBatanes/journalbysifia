import React from 'react';
import {fireEvent, render} from '@testing-library/react-native';
import SubscriberNoteUpload from '../SubscriberNoteUpload';
import {uploadSubscriberBackup} from '../../../services/journalSubscriberBackupUpload';
jest.mock('../../common/ThemedText', () => require('react-native').Text);
jest.mock('../../../services/journalSubscriberBackupUpload', () => ({uploadSubscriberBackup: jest.fn()}));
jest.mock('../../../services/journalSavedSessionNoteSnapshot', () => ({
  listSavedSessionNotes: async () => [{title: 'Meeting notes', selected_date: '2026-11-30', id: 'local-1'}],
}));

it('requires a selection and saved code, then displays confirmation from the upload service', async () => {
  jest.mocked(uploadSubscriberBackup).mockResolvedValue('stored');
  const screen = render(<SubscriberNoteUpload owner="owner" />);
  fireEvent.press(screen.getByText('Choose a Session Note'));
  fireEvent.press(await screen.findByText('Meeting notes · 2026-11-30'));
  fireEvent.press(screen.getByText('Back up selected note'));
  expect(uploadSubscriberBackup).not.toHaveBeenCalled();
  const code = 'ac'.repeat(32);
  fireEvent.changeText(screen.getByLabelText('Recovery code for upload'), code);
  fireEvent.press(screen.getByText('Back up selected note'));
  await screen.findByText(/Session Note backed up/);
  expect(uploadSubscriberBackup).toHaveBeenCalledWith('owner', {
    note: {title: 'Meeting notes', selected_date: '2026-11-30', id: 'local-1'}, code,
  });
});

it('explains when a selected note is queued and permits another selection', async () => {
  jest.mocked(uploadSubscriberBackup).mockResolvedValue('queued');
  const screen = render(<SubscriberNoteUpload owner="owner" />);
  fireEvent.press(screen.getByText('Choose a Session Note'));
  fireEvent.press(await screen.findByText('Meeting notes · 2026-11-30'));
  fireEvent.changeText(screen.getByLabelText('Recovery code for upload'), 'ac'.repeat(32));
  fireEvent.press(screen.getByText('Back up selected note'));
  await screen.findByText(/saved on this phone for upload/);
  expect(screen.queryByText(/Session Note backed up/)).toBeNull();
  expect(screen.getByText('Choose a Session Note')).toBeTruthy();
});
