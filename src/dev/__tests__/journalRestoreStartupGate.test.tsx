import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {Button} from 'react-native';
import Gate from '../JournalRestoreStartupGate';
import {checkDevelopmentRestoreAtStartup} from '../journalRestoreStartup';
import {checkDeviceRestoreAtStartup} from '../../storage/journalRestoreStorage';

jest.mock('../../storage/journalRestoreStorage', () => ({checkDeviceRestoreAtStartup: jest.fn()}));
jest.mock('../journalRestoreStartup', () => ({checkDevelopmentRestoreAtStartup: jest.fn(), releasePracticeStorageLimit: jest.fn()}));
const mockLoadApp = jest.fn();
const mockRenderApp = jest.fn(() => null);
jest.mock('../../../App', () => {
  mockLoadApp();
  return {default: mockRenderApp};
});

it('loads the app only after a successful startup check, including on retry', async () => {
  let fail!: (error: Error) => void;
  jest.mocked(checkDevelopmentRestoreAtStartup)
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }))
    .mockResolvedValueOnce('idle');
  let screen!: TestRenderer.ReactTestRenderer;
  await act(async () => { screen = TestRenderer.create(<Gate />); });
  expect(mockLoadApp).not.toHaveBeenCalled();
  await act(async () => { fail(new Error('Key unavailable')); });
  expect(mockLoadApp).not.toHaveBeenCalled();
  await act(async () => { screen.root.findByType(Button).props.onPress(); });
  expect(mockLoadApp).toHaveBeenCalledTimes(1);
  expect(mockRenderApp).toHaveBeenCalled();
  await act(async () => { screen.unmount(); });
});

it('keeps editors unmounted while storage remains full and opens after space is available', async () => {
  mockRenderApp.mockClear();
  jest.mocked(checkDevelopmentRestoreAtStartup)
    .mockResolvedValueOnce('practice-full')
    .mockResolvedValueOnce('practice-full')
    .mockResolvedValueOnce('idle');
  let screen!: TestRenderer.ReactTestRenderer;
  await act(async () => { screen = TestRenderer.create(<Gate />); });
  const button = (title: string) => screen.root.findAllByType(Button).find(node => node.props.title === title)!;
  expect(mockRenderApp).not.toHaveBeenCalled();
  await act(async () => {button('Retry').props.onPress();});
  expect(mockRenderApp).not.toHaveBeenCalled();
  await act(async () => {await button('Simulate freeing space').props.onPress();});
  expect(mockRenderApp).toHaveBeenCalled();
  await act(async () => { screen.unmount(); });
});

it('recovers the device journal before opening editors in release builds', async () => {
  const development = jest.replaceProperty(globalThis as typeof globalThis & {__DEV__: boolean}, '__DEV__', false);
  const deviceCheck = jest.mocked(checkDeviceRestoreAtStartup);
  const practiceCheck = jest.mocked(checkDevelopmentRestoreAtStartup);
  mockRenderApp.mockClear();
  practiceCheck.mockClear();
  deviceCheck.mockRejectedValueOnce(new Error('Storage unavailable')).mockResolvedValueOnce('device-recovered');
  let screen!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { screen = TestRenderer.create(<Gate />); });
    expect(mockRenderApp).not.toHaveBeenCalled();
    const buttons = screen.root.findAllByType(Button);
    expect(buttons.map(button => button.props.title)).toEqual(['Retry']);
    await act(async () => { buttons[0].props.onPress(); });
    expect(deviceCheck).toHaveBeenCalledTimes(2);
    expect(practiceCheck).not.toHaveBeenCalled();
    expect(mockRenderApp).toHaveBeenCalled();
  } finally {
    development.restore();
    await act(async () => { screen?.unmount(); });
  }
});
