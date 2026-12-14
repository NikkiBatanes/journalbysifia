import type {TurboModule} from 'react-native';
import {TurboModuleRegistry} from 'react-native';

/**
 * Practice exports and restores use fixtures. Development-only local checks
 * inspect picker photos and verify an encrypted snapshot in private scratch space.
 */
export type JournalArchiveCryptoProviderEvidence = {
  libsodiumVersion: string;
  platform: string;
  architecture: string;
  runtimeOffJavaScriptThread: boolean;
  syntheticOnly: boolean;
  mobileProviderApproved: boolean;
};

export type JournalArchiveCryptoSyntheticEvidence = {
  argon2id: boolean;
  secretstream: boolean;
  wrongPasswordRejected: boolean;
  tamperRejected: boolean;
  truncationRejected: boolean;
  reorderingRejected: boolean;
  finalTagRequired: boolean;
  sensitiveBuffersCleared: boolean;
  plaintextFileWritten: boolean;
};

export type JournalArchiveCryptoPortableVectorEvidence = {
  vectorId: string;
  vectorSha256: string;
  derivedKeyMatches: boolean;
  ciphertextMatches: boolean;
  decryptMatches: boolean;
  wrongPasswordRejected: boolean;
  tamperAndTruncationRejected: boolean;
  reorderingRejected: boolean;
  finalTagRequired: boolean;
  sensitiveBuffersCleared: boolean;
  plaintextFileWritten: boolean;
};

export type JournalArchiveCryptoFileTransportEvidence = {
  boundedChunkWrites: boolean;
  sizeLimitRejected: boolean;
  temporaryFileUsed: boolean;
  incompletePublishHidden: boolean;
  atomicPublishSucceeded: boolean;
  fileAndDirectorySynced: boolean;
  staleTemporaryCleaned: boolean;
  publishedBytesVerified: boolean;
  artifactsCleaned: boolean;
  plaintextFileWritten: boolean;
};

export type JournalArchiveCryptoMediaPackagingEvidence = {
  allowedMediaPackaged: boolean;
  contentTypeMismatchRejected: boolean;
  perAssetLimitRejected: boolean;
  aggregateLimitsRejected: boolean;
  hashMismatchRejected: boolean;
  ownerMismatchRejected: boolean;
  unsafePathRejected: boolean;
  duplicateAssetRejected: boolean;
  metadataTamperRejected: boolean;
  chunkReorderingRejected: boolean;
  missingFinalMarkerRejected: boolean;
  plaintextFileWritten: boolean;
};

export interface Spec extends TurboModule {
  isLocalBackupEnabled(): boolean;
  photoPickerBaseUri(): string;
  restoreManagedPhotos(token: string, deviceKey: string, sources: string): Promise<boolean>;
  accessManagedPhoto(reference: string, deviceKey: string, importing: boolean): Promise<string>;
  saveLocalSnapshot(recoveryCode: string, manifest: string, sources: string): Promise<string>;
  readLocalRestoreFrame(token: string, discard: boolean): Promise<string>;
  openLocalSnapshot(recoveryCode: string): Promise<string>;
  encodePracticeVaultFile(fileName: string): Promise<string>;
  stagePracticeVaultDownload(ciphertext: string): Promise<string>;
  discardVaultSnapshot(fileName: string): Promise<boolean>;
  stageVaultSnapshot(owner: string, vault: string, code: string, wrapped: string, snapshot: string, manifest: string, sources: string): Promise<string>;
  previewVaultSnapshot(owner: string, vault: string, code: string, wrapped: string, snapshot: string, fileName: string): Promise<string>;
  prepareVaultSnapshotImport(owner: string, vault: string, code: string, wrapped: string, snapshot: string, fileName: string): Promise<string>;
  verifyLocalSnapshot(manifest: string, sources: string): Promise<boolean>;
  describeLocalPickerPhoto(uri: string, remainingBytes: number): Promise<string>;
  inspectLocalPickerPhoto(uri: string, remainingBytes: number): Promise<number>;
  interruptSyntheticPhoto(afterPublication: boolean): Promise<void>;
  checkSyntheticPhotoInterruption(afterPublication: boolean): Promise<boolean>;
  stageSharedFixturePhoto(replacement: boolean): Promise<string>;
  verifySharedFixturePhotos(shared: string, other: string): Promise<boolean>;
  stageSyntheticPhoto(replacement: boolean): Promise<string>;
  verifySyntheticPhoto(name: string, replacement: boolean): Promise<boolean>;
  finishSampleRestorePreview(previewId: string, recoveryCode: string, confirm: boolean): Promise<string>;
  saveInventorySample(recoveryCode: string, entryCount: number): Promise<string>;
  chooseSampleBackupFile(exporting: boolean, recoveryCode: string): Promise<string>;
  exportSharedPhotoTransfer(): Promise<string>;
  importSharedPhotoTransfer(): Promise<string>;
  verifyTransferredPhotos(shared: string, sharedDigest: string, other: string, otherDigest: string): Promise<boolean>;
  checkRestoredPhotos(shared: string, sharedDigest: string, other: string, otherDigest: string): Promise<boolean>;
  createSubscriberVault(ownerId: string, vaultId: string): Promise<string>;
  subscriberReplacementProof(ownerId: string, audience: string, challengeId: string, vaultId: string,
    publicKeyHex: string, code: string): Promise<{publicKeyHex: string; signatureDer: string; recoveryProof: string}>;
  subscriberRecoveryProof(ownerId: string, audience: string, challengeId: string, vaultId: string,
    publicKeyHex: string, code: string, wrapped: string, fingerprint: string): Promise<string>;
  subscriberDeviceProof(ownerId: string, audience: string, challengeId: string, vaultId: string,
    commitment: string): Promise<{publicKeyHex: string; signatureDer: string}>;
  stageSubscriberDownload(ciphertext: string): Promise<string>;
  encodeSubscriberVaultPart(fileName: string, offset: number, totalBytes: number): Promise<string>;
  encodeSubscriberVaultFile(fileName: string): Promise<string>;
  subscriberUploadProof(ownerId: string, audience: string, challengeId: string, snapshotId: string, ciphertext: string): Promise<{
    publicKeyHex: string; digest: string; signatureDer: string;
  }>;
  subscriberDownloadProof(ownerId: string, audience: string, challengeId: string, snapshotId: string): Promise<{
    publicKeyHex: string; signatureDer: string;
  }>;
  subscriberDeleteProof(ownerId: string, audience: string, challengeId: string, snapshotId: string): Promise<{
    publicKeyHex: string; signatureDer: string;
  }>;
  subscriberHistoryProof(ownerId: string, audience: string, challengeId: string): Promise<{
    publicKeyHex: string; signatureDer: string;
  }>;
  practiceDeviceProof(ownerId: string, ciphertext: string, message: string): Promise<{
    publicKeyHex: string; fingerprint: string; digest: string; signatureDer: string;
  }>;
  practiceVaultRecovery(vaultId: string, code: string, wrapped: string, creating: boolean): Promise<string>;
  practiceRecoveryVerifier(ownerId: string, vaultId: string, code: string): Promise<string>;
  practiceRecoverySignature(ownerId: string, vaultId: string, code: string, message: string): Promise<string>;
  practiceVaultSnapshot(ownerId: string, vaultId: string, code: string, wrapped: string, snapshotId: string, encoded: string, creating: boolean): Promise<string>;
  wrapSubscriberVaultForDevice(ownerId: string, vaultId: string, code: string, wrapped: string): Promise<string>;
  wrapPracticeVaultForDevice(ownerId: string, vaultId: string, code: string, wrapped: string): Promise<string>;
  practiceAccountVaultRecovery(ownerId: string, vaultId: string, code: string, wrapped: string, creating: boolean): Promise<string>;
  openPracticeVaultEntry(vaultId: string, secret: string, wrapped: string, entry: string, importing: boolean): Promise<string>;
  cloudPracticeSnapshot(recoveryCode: string, encoded: string, creating: boolean): Promise<string>;
  exportSyntheticTransfer(): Promise<string>;
  importSyntheticTransfer(): Promise<string>;
  getProviderEvidence(): Promise<JournalArchiveCryptoProviderEvidence>;
  runSyntheticSelfTest(): Promise<JournalArchiveCryptoSyntheticEvidence>;
  runPortableVectorSelfTest(): Promise<JournalArchiveCryptoPortableVectorEvidence>;
  runFileTransportSelfTest(): Promise<JournalArchiveCryptoFileTransportEvidence>;
  runMediaPackagingSelfTest(): Promise<JournalArchiveCryptoMediaPackagingEvidence>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('JournalArchiveCrypto');
