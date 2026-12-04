import { Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';

@WebSocketGateway({
  cors: { origin: '*' },
})
export class RealtimeGateway {
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server: Server;

  @SubscribeMessage('join')
  handleJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { room: string },
  ) {
    if (payload?.room) {
      client.join(payload.room);
      this.logger.debug(`Socket ${client.id} joined room ${payload.room}`);
      return { joined: payload.room };
    }
    return { joined: null };
  }

  emitToRoom(room: string, event: string, data: unknown) {
    if (this.server) {
      this.server.to(room).emit(event, data);
    }
  }

  emitToCourier(courierId: string, event: string, data: unknown) {
    this.emitToRoom(`courier:${courierId}`, event, data);
  }

  emitToVendor(vendorId: string, event: string, data: unknown) {
    this.emitToRoom(`vendor:${vendorId}`, event, data);
  }

  emitToOrder(orderId: string, event: string, data: unknown) {
    this.emitToRoom(`order:${orderId}`, event, data);
  }

  emitToAdmin(event: string, data: unknown) {
    this.emitToRoom('admin:live', event, data);
  }
}
