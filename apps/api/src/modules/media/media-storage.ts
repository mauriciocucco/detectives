import { EvidenceAsset } from "@detectives/contracts";

export interface MediaStoragePutInput {
  fileName: string;
  mediaType: string;
  sourceFilePath: string;
  storageKey: string;
}

export interface MediaStoragePutResult {
  byteSize: number;
  storageKey: string;
  storageProvider: string;
  urlPath?: string;
}

export interface MediaStorage {
  readonly provider: string;
  deleteObject(asset: EvidenceAsset): Promise<void>;
  getObjectBuffer(asset: EvidenceAsset): Promise<Buffer>;
  putObject(input: MediaStoragePutInput): Promise<MediaStoragePutResult>;
}
