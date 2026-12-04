import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PaymentMethod, WalletOwnerType } from '@prisma/client';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';

describe('Guzar Express E2E (Kattaqo‘rg‘on)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;

  let customerToken: string;
  let vendorToken: string;
  let adminToken: string;
  let carCourierToken: string;
  let scooterCourierToken: string;
  let walkCourierToken: string;

  let umidKafeId: string;
  let hotdogId: string;

  async function login(phone: string) {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ phone, password: '123456' })
      .expect(201);
    return res.body as {
      accessToken: string;
      user: { id: string; vendorId: string | null; courierId: string | null };
    };
  }

  async function getEscrowBalance() {
    const w = await prisma.wallet.findUniqueOrThrow({
      where: {
        ownerType_ownerId: {
          ownerType: WalletOwnerType.PLATFORM_ESCROW,
          ownerId: 'PLATFORM',
        },
      },
    });
    return w.balanceUzs;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    redis = app.get(RedisService);

    // Clean any leftovers from previous test runs while preserving seeded data
    await prisma.ledgerEntry.deleteMany({});
    await prisma.withdrawalRequest.deleteMany({});
    await prisma.orderItem.deleteMany({});
    await prisma.order.deleteMany({});
    await prisma.wallet.updateMany({ data: { balanceUzs: 0 } });
    await redis.client.del('couriers:online');

    const [cust, vend, adm, car, scooter, walk] = await Promise.all([
      login('+998901111111'),
      login('+998902222221'),
      login('+998901000000'),
      login('+998903333331'),
      login('+998903333332'),
      login('+998903333334'),
    ]);

    customerToken = cust.accessToken;
    vendorToken = vend.accessToken;
    adminToken = adm.accessToken;
    carCourierToken = car.accessToken;
    scooterCourierToken = scooter.accessToken;
    walkCourierToken = walk.accessToken;

    const vendorsRes = await request(app.getHttpServer())
      .get('/api/v1/vendors')
      .expect(200);
    const umidKafe = vendorsRes.body.find((v: any) => v.name === 'Umid Kafe');
    expect(umidKafe).toBeDefined();
    umidKafeId = umidKafe.id;

    const hotdog = umidKafe.products.find((p: any) => p.name === 'Hotdog');
    expect(hotdog).toBeDefined();
    expect(hotdog.priceUzs).toBe(22000);
    hotdogId = hotdog.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('Test 4: Self-hosted Map Config & Dynamic Pricing Quote API (Variant B <= 5km = 5000 UZS)', async () => {
    const mapCfg = await request(app.getHttpServer())
      .get('/api/v1/geo/map-config')
      .expect(200);
    expect(mapCfg.body.center.lat).toBe(39.8989);
    expect(mapCfg.body.layers.satellite).toContain('/api/v1/geo/tiles/satellite/');

    const quoteRes = await request(app.getHttpServer())
      .post('/api/v1/pricing/quote')
      .send({
        vendorId: umidKafeId,
        dropoffLat: 39.914,
        dropoffLng: 66.272,
      })
      .expect(201);

    expect(quoteRes.body.distanceMeters).toBeGreaterThan(2000);
    expect(quoteRes.body.distanceMeters).toBeLessThan(5000);
    expect(quoteRes.body.deliveryFeeUzs).toBe(5000);
    expect(Array.isArray(quoteRes.body.geometry)).toBe(true);
  });

  it('Test 1: Online Escrow + 0% Commission + Vehicle Filter + Atomic Concurrency', async () => {
    // Bring Walk (max 1.5km), Car (50km), and Scooter (7km) online near Umid Kafe
    await request(app.getHttpServer())
      .patch('/api/v1/couriers/me/status')
      .set('Authorization', `Bearer ${walkCourierToken}`)
      .send({ isOnline: true, lat: 39.899, lng: 66.2562 })
      .expect(200);

    await request(app.getHttpServer())
      .patch('/api/v1/couriers/me/status')
      .set('Authorization', `Bearer ${carCourierToken}`)
      .send({ isOnline: true, lat: 39.8992, lng: 66.2565 })
      .expect(200);

    await request(app.getHttpServer())
      .patch('/api/v1/couriers/me/status')
      .set('Authorization', `Bearer ${scooterCourierToken}`)
      .send({ isOnline: true, lat: 39.8985, lng: 66.2558 })
      .expect(200);

    // Customer orders 4x Hotdog (88,000 UZS) ~2.8 km away -> deliveryFee = 5,000, total = 93,000
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        vendorId: umidKafeId,
        items: [{ productId: hotdogId, quantity: 4 }],
        paymentMethod: PaymentMethod.ONLINE,
        dropoffLat: 39.914,
        dropoffLng: 66.272,
        dropoffAddress: 'Bog‘ishamol MFY 25-uy',
      })
      .expect(201);

    const order = createRes.body.order;
    expect(order.itemsSubtotalUzs).toBe(88000);
    expect(order.deliveryFeeUzs).toBe(5000);
    expect(order.totalUzs).toBe(93000);
    expect(order.status).toBe('PENDING_PAYMENT');

    // Confirm Sandbox online payment -> Escrow increases by +93,000
    await request(app.getHttpServer())
      .post(`/api/v1/payments/sandbox/confirm/${order.id}`)
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(201);

    expect(await getEscrowBalance()).toBe(93000);

    // Vendor accepts -> status becomes SEARCHING_COURIER
    await request(app.getHttpServer())
      .post(`/api/v1/orders/${order.id}/vendor-accept`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ prepTimeMin: 15 })
      .expect(201);

    // Vehicle distance filter check: Walk (1.5km) should NOT see ~2.8km order, Car SHOULD see it
    const walkAvail = await request(app.getHttpServer())
      .get('/api/v1/dispatch/available')
      .set('Authorization', `Bearer ${walkCourierToken}`)
      .expect(200);
    expect(walkAvail.body.some((o: any) => o.id === order.id)).toBe(false);

    const carAvail = await request(app.getHttpServer())
      .get('/api/v1/dispatch/available')
      .set('Authorization', `Bearer ${carCourierToken}`)
      .expect(200);
    expect(carAvail.body.some((o: any) => o.id === order.id)).toBe(true);

    // Concurrency check: Car and Scooter try to claim simultaneously
    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/orders/${order.id}/courier-accept`)
        .set('Authorization', `Bearer ${carCourierToken}`),
      request(app.getHttpServer())
        .post(`/api/v1/orders/${order.id}/courier-accept`)
        .set('Authorization', `Bearer ${scooterCourierToken}`),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const winnerToken = r1.status === 201 ? carCourierToken : scooterCourierToken;

    // Wrong pickup PIN rejected
    await request(app.getHttpServer())
      .post(`/api/v1/orders/${order.id}/pickup`)
      .set('Authorization', `Bearer ${winnerToken}`)
      .send({ pin: '0000' })
      .expect(400);

    // Correct pickup PIN -> vendor credited +88,000, Escrow drops to 5,000, Revenue = 0
    await request(app.getHttpServer())
      .post(`/api/v1/orders/${order.id}/pickup`)
      .set('Authorization', `Bearer ${winnerToken}`)
      .send({ pin: order.pickupPin })
      .expect(201);

    expect(await getEscrowBalance()).toBe(5000);

    const vendorWallet = await request(app.getHttpServer())
      .get('/api/v1/wallets/me')
      .set('Authorization', `Bearer ${vendorToken}`)
      .expect(200);
    expect(vendorWallet.body.wallet.balanceUzs).toBe(88000);

    // Correct delivery PIN -> courier credited +5,000, Escrow drops to 0, Revenue = 0
    await request(app.getHttpServer())
      .post(`/api/v1/orders/${order.id}/deliver`)
      .set('Authorization', `Bearer ${winnerToken}`)
      .send({ pin: order.deliveryPin })
      .expect(201);

    expect(await getEscrowBalance()).toBe(0);

    const winnerWallet = await request(app.getHttpServer())
      .get('/api/v1/wallets/me')
      .set('Authorization', `Bearer ${winnerToken}`)
      .expect(200);
    expect(winnerWallet.body.wallet.balanceUzs).toBe(5000);

    const adminWallet = await request(app.getHttpServer())
      .get('/api/v1/wallets/me')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminWallet.body.wallet.balanceUzs).toBe(0);
  });

  it('Test 2: Cash on Delivery (CASH) full flow without altering Escrow', async () => {
    const escrowBefore = await getEscrowBalance();

    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        vendorId: umidKafeId,
        items: [{ productId: hotdogId, quantity: 2 }],
        paymentMethod: PaymentMethod.CASH,
        dropoffLat: 39.901,
        dropoffLng: 66.259,
        dropoffAddress: 'Amir Temur 50',
      })
      .expect(201);

    const order = createRes.body.order;
    expect(order.status).toBe('WAITING_VENDOR');
    expect(order.totalUzs).toBe(44000 + 5000);

    await request(app.getHttpServer())
      .post(`/api/v1/orders/${order.id}/vendor-accept`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ prepTimeMin: 10 })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/orders/${order.id}/courier-accept`)
      .set('Authorization', `Bearer ${scooterCourierToken}`)
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/orders/${order.id}/pickup`)
      .set('Authorization', `Bearer ${scooterCourierToken}`)
      .send({ pin: order.pickupPin })
      .expect(201);

    const deliverRes = await request(app.getHttpServer())
      .post(`/api/v1/orders/${order.id}/deliver`)
      .set('Authorization', `Bearer ${scooterCourierToken}`)
      .send({ pin: order.deliveryPin })
      .expect(201);

    expect(deliverRes.body.status).toBe('DELIVERED');
    expect(deliverRes.body.paymentStatus).toBe('SETTLED');
    expect(await getEscrowBalance()).toBe(escrowBefore);

    const cashEntries = await prisma.ledgerEntry.findMany({
      where: { orderId: order.id },
    });
    expect(cashEntries.length).toBe(2);
    expect(cashEntries.every((e) => e.entryType === 'CASH_ORDER_RECORD')).toBe(true);
  });

  it('Test 3: Online Order Cancel + Refund releases Escrow back to 0', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        vendorId: umidKafeId,
        items: [{ productId: hotdogId, quantity: 1 }],
        paymentMethod: PaymentMethod.ONLINE,
        dropoffLat: 39.902,
        dropoffLng: 66.26,
        dropoffAddress: 'Navoiy 12',
      })
      .expect(201);

    const order = createRes.body.order;
    await request(app.getHttpServer())
      .post(`/api/v1/payments/sandbox/confirm/${order.id}`)
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(201);

    expect(await getEscrowBalance()).toBe(27000);

    const cancelRes = await request(app.getHttpServer())
      .post(`/api/v1/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ reason: 'Fikrim o‘zgardi' })
      .expect(201);

    expect(cancelRes.body.status).toBe('CANCELLED');
    expect(cancelRes.body.paymentStatus).toBe('REFUNDED');
    expect(await getEscrowBalance()).toBe(0);

    const custWallet = await request(app.getHttpServer())
      .get('/api/v1/wallets/me')
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(200);
    expect(custWallet.body.wallet.balanceUzs).toBe(27000);
  });

  it('Test 5: Admin couriers list, verify, and vendor update endpoints', async () => {
    const couriersRes = await request(app.getHttpServer())
      .get('/api/v1/admin/couriers')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(couriersRes.body.length).toBe(4);

    const walkCourier = couriersRes.body.find((c: any) => c.vehicleType === 'WALK');
    expect(walkCourier).toBeDefined();

    const verifiedRes = await request(app.getHttpServer())
      .patch(`/api/v1/admin/couriers/${walkCourier.id}/verify`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isVerified: true, maxDistanceKm: 2.0 })
      .expect(200);
    expect(verifiedRes.body.maxDistanceKm).toBe(2.0);

    // Restore original maxDistanceKm
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/couriers/${walkCourier.id}/verify`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isVerified: true, maxDistanceKm: 1.5 })
      .expect(200);

    const patchVendorRes = await request(app.getHttpServer())
      .patch(`/api/v1/admin/vendors/${umidKafeId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ prepTimeAvgMin: 15 })
      .expect(200);
    expect(patchVendorRes.body.prepTimeAvgMin).toBe(15);

    const walletsRes = await request(app.getHttpServer())
      .get('/api/v1/admin/wallets')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(typeof walletsRes.body.escrowBalanceUzs).toBe('number');
    expect(typeof walletsRes.body.revenueBalanceUzs).toBe('number');
  });
});
