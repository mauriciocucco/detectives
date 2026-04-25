import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { CloudinaryMediaStorageService } from "./cloudinary-media-storage.service";
import { LocalMediaStorageService } from "./local-media-storage.service";
import { MediaStorage } from "./media-storage";

@Injectable()
export class MediaStorageRegistryService {
  private readonly providers = new Map<string, MediaStorage>();
  private readonly defaultProviderName: string;

  constructor(
    configService: ConfigService,
    localMediaStorageService: LocalMediaStorageService,
    cloudinaryMediaStorageService: CloudinaryMediaStorageService,
  ) {
    this.defaultProviderName = (configService.get<string>("MEDIA_STORAGE_PROVIDER") ?? "local")
      .trim()
      .toLowerCase();

    for (const provider of [localMediaStorageService, cloudinaryMediaStorageService]) {
      this.providers.set(provider.provider, provider);
    }
  }

  getDefaultProvider(): MediaStorage {
    return this.getProvider(this.defaultProviderName);
  }

  getProvider(providerName: string): MediaStorage {
    const normalizedName = providerName.trim().toLowerCase();
    const provider = this.providers.get(normalizedName);

    if (!provider) {
      throw new ServiceUnavailableException(
        `Media storage provider "${providerName}" is not registered.`,
      );
    }

    return provider;
  }
}
