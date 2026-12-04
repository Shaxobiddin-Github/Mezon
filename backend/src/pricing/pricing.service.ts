import { Injectable, NotFoundException } from '@nestjs/common';
import { PricingRule } from '@prisma/client';
import { GeoService, RouteResult } from '../geo/geo.service';
import { PrismaService } from '../prisma/prisma.service';
import { UpdatePricingRuleDto } from './dto/pricing.dto';

export interface PriceBreakdown {
  distanceMeters: number;
  distanceKm: number;
  estimatedDurationSec: number;
  routingSource: 'OSRM' | 'FALLBACK';
  geometry: [number, number][];
  deliveryFeeUzs: number;
  serviceFeeUzs: number;
  nightFeeAppliedUzs: number;
  surgeMultiplier: number;
  ruleSummary: {
    baseDistanceKm: number;
    basePriceUzs: number;
    pricePerExtraKmUzs: number;
  };
}

export function isNightHour(
  hour: number,
  startHour: number,
  endHour: number,
): boolean {
  if (startHour === endHour) return false;
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  // Wrap around midnight (e.g., 22..6)
  return hour >= startHour || hour < endHour;
}

export function computeDeliveryPrice(
  distanceMeters: number,
  rule: Pick<
    PricingRule,
    | 'baseDistanceKm'
    | 'basePriceUzs'
    | 'pricePerExtraKmUzs'
    | 'nightFeeUzs'
    | 'nightStartHour'
    | 'nightEndHour'
    | 'surgeMultiplier'
    | 'serviceFeeUzs'
  >,
  now: Date = new Date(),
): {
  deliveryFeeUzs: number;
  serviceFeeUzs: number;
  nightFeeAppliedUzs: number;
} {
  const distanceKm = distanceMeters / 1000;
  let rawDelivery = rule.basePriceUzs;

  if (distanceKm > rule.baseDistanceKm) {
    const extraKm = Math.ceil(distanceKm - rule.baseDistanceKm);
    rawDelivery += extraKm * rule.pricePerExtraKmUzs;
  }

  const nightApplied = isNightHour(
    now.getHours(),
    rule.nightStartHour,
    rule.nightEndHour,
  )
    ? rule.nightFeeUzs
    : 0;

  rawDelivery += nightApplied;
  rawDelivery = rawDelivery * rule.surgeMultiplier;

  // Round to nearest 500 UZS for clean cash & online totals
  const deliveryFeeUzs = Math.round(rawDelivery / 500) * 500;

  return {
    deliveryFeeUzs,
    serviceFeeUzs: rule.serviceFeeUzs,
    nightFeeAppliedUzs: nightApplied,
  };
}

@Injectable()
export class PricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly geoService: GeoService,
  ) {}

  async getActiveRule(): Promise<PricingRule> {
    let rule = await this.prisma.pricingRule.findFirst({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!rule) {
      rule = await this.prisma.pricingRule.upsert({
        where: { city: "Kattaqo'rg'on" },
        update: {},
        create: {
          city: "Kattaqo'rg'on",
          baseDistanceKm: 5.0,
          basePriceUzs: 5000,
          pricePerExtraKmUzs: 1500,
          serviceFeeUzs: 0,
        },
      });
    }
    return rule;
  }

  async updateRule(dto: UpdatePricingRuleDto): Promise<PricingRule> {
    const current = await this.getActiveRule();
    return this.prisma.pricingRule.update({
      where: { id: current.id },
      data: dto,
    });
  }

  async calculateQuote(
    vendorId: string,
    dropoffLat: number,
    dropoffLng: number,
  ): Promise<PriceBreakdown> {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id: vendorId },
    });
    if (!vendor) {
      throw new NotFoundException('Do‘kon yoki kafe topilmadi');
    }

    const [route, rule]: [RouteResult, PricingRule] = await Promise.all([
      this.geoService.calculateRoute(
        vendor.lat,
        vendor.lng,
        dropoffLat,
        dropoffLng,
        'driving',
      ),
      this.getActiveRule(),
    ]);

    const computed = computeDeliveryPrice(route.distanceMeters, rule);

    return {
      distanceMeters: route.distanceMeters,
      distanceKm: Number((route.distanceMeters / 1000).toFixed(2)),
      estimatedDurationSec: route.durationSeconds,
      routingSource: route.source,
      geometry: route.geometry,
      deliveryFeeUzs: computed.deliveryFeeUzs,
      serviceFeeUzs: computed.serviceFeeUzs,
      nightFeeAppliedUzs: computed.nightFeeAppliedUzs,
      surgeMultiplier: rule.surgeMultiplier,
      ruleSummary: {
        baseDistanceKm: rule.baseDistanceKm,
        basePriceUzs: rule.basePriceUzs,
        pricePerExtraKmUzs: rule.pricePerExtraKmUzs,
      },
    };
  }
}
