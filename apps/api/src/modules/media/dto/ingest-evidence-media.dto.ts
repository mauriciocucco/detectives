import { IsArray, IsOptional, IsString, MaxLength } from "class-validator";

export class IngestEvidenceMediaDto {
  @IsString()
  @MaxLength(500)
  sourceFilePath!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  fileName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  mediaType?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  requestedDerivatives?: string[];
}
