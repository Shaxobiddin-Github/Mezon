import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRole, VehicleType } from '@prisma/client';
import {
  IsEnum,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';

export class RegisterDto {
  @ApiProperty({ example: '+998901234567' })
  @IsString()
  @MinLength(7)
  phone: string;

  @ApiProperty({ example: 'Azizbek' })
  @IsString()
  @MinLength(2)
  fullName: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  @MinLength(4)
  password: string;

  @ApiPropertyOptional({ enum: UserRole, default: UserRole.CUSTOMER })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @ApiPropertyOptional({ enum: VehicleType })
  @IsOptional()
  @IsEnum(VehicleType)
  vehicleType?: VehicleType;

  @ApiPropertyOptional({ example: 'Chevrolet Spark' })
  @IsOptional()
  @IsString()
  vehicleModel?: string;

  @ApiPropertyOptional({ example: '30 A 123 BB' })
  @IsOptional()
  @IsString()
  plateNumber?: string;
}

export class LoginDto {
  @ApiProperty({ example: '+998901111111' })
  @IsString()
  phone: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  password: string;
}
