import {
  PrismaClient,
  UserRole,
  VendorCategory,
  VehicleType,
  WalletOwnerType,
} from '@prisma/client';
import * as bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const passwordHash = await bcrypt.hash('123456', 10);

  // 1. Kattaqo'rg'on default pricing rule (Variant B: 0-5 km = 5,000 UZS, +1,500 per extra km)
  await prisma.pricingRule.upsert({
    where: { city: "Kattaqo'rg'on" },
    update: {},
    create: {
      city: "Kattaqo'rg'on",
      baseDistanceKm: 5.0,
      basePriceUzs: 5000,
      pricePerExtraKmUzs: 1500,
      nightFeeUzs: 0,
      nightStartHour: 22,
      nightEndHour: 6,
      surgeMultiplier: 1.0,
      serviceFeeUzs: 0,
      isActive: true,
    },
  });

  // 2. Platform system wallets
  for (const ownerType of [
    WalletOwnerType.PLATFORM_ESCROW,
    WalletOwnerType.PLATFORM_REVENUE,
    WalletOwnerType.EXTERNAL_PAYMENT_GATEWAY,
  ]) {
    await prisma.wallet.upsert({
      where: {
        ownerType_ownerId: {
          ownerType,
          ownerId: 'PLATFORM',
        },
      },
      update: {},
      create: {
        ownerType,
        ownerId: 'PLATFORM',
        balanceUzs: 0,
      },
    });
  }

  // 3. Admin & Customer
  await prisma.user.upsert({
    where: { phone: '+998901000000' },
    update: {},
    create: {
      phone: '+998901000000',
      fullName: 'Guzar Admin',
      passwordHash,
      role: UserRole.ADMIN,
    },
  });

  const customer = await prisma.user.upsert({
    where: { phone: '+998901111111' },
    update: {},
    create: {
      phone: '+998901111111',
      fullName: 'Sardor Mijoz',
      passwordHash,
      role: UserRole.CUSTOMER,
    },
  });

  await prisma.wallet.upsert({
    where: {
      ownerType_ownerId: {
        ownerType: WalletOwnerType.CUSTOMER,
        ownerId: customer.id,
      },
    },
    update: {},
    create: {
      ownerType: WalletOwnerType.CUSTOMER,
      ownerId: customer.id,
      balanceUzs: 0,
    },
  });

  // 4. Kattaqo'rg'on Vendors + Products
  const vendorsSeed = [
    {
      ownerPhone: '+998902222221',
      ownerName: 'Umidbek (Umid Kafe)',
      name: 'Umid Kafe',
      category: VendorCategory.FASTFOOD,
      description: 'Kattaqo‘rg‘on markazidagi eng mazali hotdog va lavashlar',
      phone: '+998902222221',
      addressText: 'Kattaqo‘rg‘on sh., Amir Temur ko‘chasi 14',
      lat: 39.8989,
      lng: 66.2561,
      prepTimeAvgMin: 15,
      products: [
        { name: 'Hotdog', priceUzs: 22000, categoryName: 'Fastfood', weightGrams: 280 },
        { name: 'Lavash (Standart)', priceUzs: 28000, categoryName: 'Fastfood', weightGrams: 350 },
        { name: 'Gamburger', priceUzs: 25000, categoryName: 'Fastfood', weightGrams: 300 },
        { name: 'Coca-Cola 1L', priceUzs: 12000, categoryName: 'Ichimliklar', weightGrams: 1000 },
      ],
    },
    {
      ownerPhone: '+998902222222',
      ownerName: 'Akmal (Osh Markazi)',
      name: 'Kattaqo‘rg‘on Osh Markazi',
      category: VendorCategory.OSHXONA,
      description: 'An’anaviy to‘y oshi va qo‘y go‘shtli shashliklar',
      phone: '+998902222222',
      addressText: 'Kattaqo‘rg‘on sh., Alisher Navoiy ko‘chasi 42',
      lat: 39.9035,
      lng: 66.261,
      prepTimeAvgMin: 20,
      products: [
        { name: 'To‘y oshi (1 porsiya)', priceUzs: 32000, categoryName: 'Milliy taomlar', weightGrams: 450 },
        { name: 'Shashlik qiyma', priceUzs: 16000, categoryName: 'Kaboblar', weightGrams: 180 },
        { name: 'Issiq non', priceUzs: 4000, categoryName: 'Non', weightGrams: 250 },
      ],
    },
    {
      ownerPhone: '+998902222223',
      ownerName: 'Dilnoza (Guzar Supermarket)',
      name: 'Guzar Supermarket',
      category: VendorCategory.SHOP,
      description: 'Kundalik oziq-ovqat va ichimliklar do‘koni',
      phone: '+998902222223',
      addressText: 'Kattaqo‘rg‘on sh., Chinobod mahallasi 8',
      lat: 39.8942,
      lng: 66.2495,
      prepTimeAvgMin: 10,
      products: [
        { name: 'Sut 1L', priceUzs: 14000, categoryName: 'Sut mahsulotlari', weightGrams: 1000 },
        { name: 'Ko‘k choy 100g', priceUzs: 18000, categoryName: 'Choy va qahva', weightGrams: 100 },
        { name: 'Meva to‘plami (2kg)', priceUzs: 45000, categoryName: 'Mevalar', weightGrams: 2000 },
      ],
    },
  ];

  for (const v of vendorsSeed) {
    const owner = await prisma.user.upsert({
      where: { phone: v.ownerPhone },
      update: {},
      create: {
        phone: v.ownerPhone,
        fullName: v.ownerName,
        passwordHash,
        role: UserRole.VENDOR_OWNER,
      },
    });

    const vendor = await prisma.vendor.upsert({
      where: { ownerId: owner.id },
      update: {},
      create: {
        ownerId: owner.id,
        name: v.name,
        category: v.category,
        description: v.description,
        phone: v.phone,
        addressText: v.addressText,
        lat: v.lat,
        lng: v.lng,
        isOpen: true,
        isActive: true,
        commissionRate: 0.0,
        prepTimeAvgMin: v.prepTimeAvgMin,
      },
    });

    await prisma.wallet.upsert({
      where: {
        ownerType_ownerId: {
          ownerType: WalletOwnerType.VENDOR,
          ownerId: vendor.id,
        },
      },
      update: {},
      create: {
        ownerType: WalletOwnerType.VENDOR,
        ownerId: vendor.id,
        balanceUzs: 0,
      },
    });

    const existingCount = await prisma.product.count({
      where: { vendorId: vendor.id },
    });
    if (existingCount === 0) {
      await prisma.product.createMany({
        data: v.products.map((p) => ({
          vendorId: vendor.id,
          name: p.name,
          priceUzs: p.priceUzs,
          categoryName: p.categoryName,
          weightGrams: p.weightGrams,
          isAvailable: true,
        })),
      });
    }
  }

  // 5. Seed Couriers (all 4 vehicle types)
  const couriersSeed = [
    {
      phone: '+998903333331',
      fullName: 'Jasur (Taksi Cobalt)',
      vehicleType: VehicleType.CAR,
      vehicleModel: 'Chevrolet Cobalt',
      plateNumber: '30 A 777 AA',
      maxDistanceKm: 50.0,
    },
    {
      phone: '+998903333332',
      fullName: 'Bekzod (Skuter)',
      vehicleType: VehicleType.SCOOTER,
      vehicleModel: 'Honda Dio',
      plateNumber: null,
      maxDistanceKm: 7.0,
    },
    {
      phone: '+998903333333',
      fullName: 'Ali (Velosiped)',
      vehicleType: VehicleType.BIKE,
      vehicleModel: 'Sport Bike',
      plateNumber: null,
      maxDistanceKm: 3.5,
    },
    {
      phone: '+998903333334',
      fullName: 'Dilshod (Piyoda)',
      vehicleType: VehicleType.WALK,
      vehicleModel: null,
      plateNumber: null,
      maxDistanceKm: 1.5,
    },
  ];

  for (const c of couriersSeed) {
    const user = await prisma.user.upsert({
      where: { phone: c.phone },
      update: {},
      create: {
        phone: c.phone,
        fullName: c.fullName,
        passwordHash,
        role: UserRole.COURIER,
      },
    });

    const courier = await prisma.courier.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        userId: user.id,
        vehicleType: c.vehicleType,
        vehicleModel: c.vehicleModel,
        plateNumber: c.plateNumber,
        isOnline: false,
        isVerified: true,
        maxDistanceKm: c.maxDistanceKm,
      },
    });

    await prisma.wallet.upsert({
      where: {
        ownerType_ownerId: {
          ownerType: WalletOwnerType.COURIER,
          ownerId: courier.id,
        },
      },
      update: {},
      create: {
        ownerType: WalletOwnerType.COURIER,
        ownerId: courier.id,
        balanceUzs: 0,
      },
    });
  }

  console.log('Seed completed successfully for Guzar Express (Kattaqo‘rg‘on).');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
