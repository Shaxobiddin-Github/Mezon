import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNumber, IsOptional, Max, Min } from 'class-validator';

export class UpdateCourierStatusDto {
  @ApiProperty()
  @IsBoolean()
  isOnline: boolean;

  @ApiPropertyOptional({ example: 39.899 })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @ApiPropertyOptional({ example: 66.2562 })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng?: number;
}

export class UpdateCourierLocationDto {
  @ApiProperty({ example: 39.899 })
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat: number;

  @ApiProperty({ example: 66.2562 })
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng: number;
}
