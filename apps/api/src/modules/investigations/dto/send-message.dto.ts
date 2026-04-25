import { IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

export class SendMessageDto {
  @IsString()
  @IsNotEmpty()
  characterId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1_000)
  content!: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  clientTurnId?: string;
}
