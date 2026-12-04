import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiQuery, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { GeoService, RoutingProfile } from './geo.service';

@ApiTags('Geo & Self-Hosted Map')
@Controller('geo')
export class GeoController {
  constructor(private readonly geoService: GeoService) {}

  @Get('map-config')
  getMapConfig(@Req() req: Request) {
    const protocol = req.protocol || 'http';
    const host = req.get('host') || 'localhost:3000';
    return this.geoService.getMapConfig(`${protocol}://${host}`);
  }

  @Get('tiles/:layer/:z/:x/:y')
  async getTile(
    @Param('layer') layer: string,
    @Param('z', ParseIntPipe) z: number,
    @Param('x', ParseIntPipe) x: number,
    @Param('y', ParseIntPipe) y: number,
    @Res() res: Response,
  ) {
    const tile = await this.geoService.getTile(layer, z, x, y);
    res.setHeader('Content-Type', tile.contentType);
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.send(tile.buffer);
  }

  @Get('route')
  @ApiQuery({ name: 'fromLat', type: Number })
  @ApiQuery({ name: 'fromLng', type: Number })
  @ApiQuery({ name: 'toLat', type: Number })
  @ApiQuery({ name: 'toLng', type: Number })
  @ApiQuery({ name: 'profile', required: false, enum: ['driving', 'bike', 'foot'] })
  getRoute(
    @Query('fromLat') fromLat: string,
    @Query('fromLng') fromLng: string,
    @Query('toLat') toLat: string,
    @Query('toLng') toLng: string,
    @Query('profile') profile?: RoutingProfile,
  ) {
    return this.geoService.calculateRoute(
      Number(fromLat),
      Number(fromLng),
      Number(toLat),
      Number(toLng),
      profile ?? 'driving',
    );
  }
}
