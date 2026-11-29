package com.ikea.server.web;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ikea.server.constant.SecurityConstants;
import com.ikea.server.data.ChatHistoryStore;
import com.ikea.server.dto.order.OrderResponse;
import com.ikea.server.data.ChatKnowledgeStore;
import com.ikea.server.service.ChatRequestGuard;
import com.ikea.server.service.NovaSupportClient;
import com.ikea.server.service.OrderService;
import com.ikea.server.service.SupportProductCatalog;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

class StorefrontReceiptTest {
  private final ObjectMapper mapper = new ObjectMapper();
  private final List<String> requests = new ArrayList<>();
  private final List<Boolean> signatures = new ArrayList<>();
  private final String secret = "local-fixture";
  private HttpServer upstream;
  private ChatController controller;
  private final OrderService orders = mock(OrderService.class);
  private final ChatHistoryStore history = mock(ChatHistoryStore.class);
  private boolean legacy;
  private boolean rejectOrderGrant;
  private int receiptStatus = 204;

  @BeforeEach void start() throws Exception {
    upstream = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    upstream.createContext("/v1/integrations/buzud/", exchange -> {
      String raw = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
      requests.add(raw);
      String timestamp = exchange.getRequestHeaders().getFirst("X-Support-Timestamp");
      try {
        var signer = Mac.getInstance("HmacSHA256");
        signer.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        String expected = HexFormat.of().formatHex(signer.doFinal(
            ("buzud\n" + timestamp + "\n" + raw).getBytes(StandardCharsets.UTF_8)));
        signatures.add(expected.equals(exchange.getRequestHeaders().getFirst("X-Support-Signature")));
      } catch (java.security.GeneralSecurityException ex) {
        throw new AssertionError(ex);
      }
      if (exchange.getRequestURI().getPath().endsWith("/receipt")) {
        exchange.sendResponseHeaders(receiptStatus, -1);
      } else if (legacy && mapper.readTree(raw).has("receipt_version")) {
        exchange.sendResponseHeaders(422, -1);
      } else {
        String path = exchange.getRequestURI().getPath();
        String json;
        if (path.endsWith("/order-reply")) {
          if (rejectOrderGrant) {
            exchange.sendResponseHeaders(503, -1);
            exchange.close();
            return;
          }
          json = raw.contains("order_start") ? "{\"start_ticket\":\"internal\",\"receipt_token\":null}"
              : "{\"receipt_token\":\"order-grant\"}";
        } else if (path.endsWith("/handoff")) {
          json = "{\"status\":\"claimed\",\"replies\":[{\"sequence\":2,\"text\":\"hello\""
              + (legacy ? "" : ",\"receipt_token\":\"staff-grant\"") + "}]}";
        } else {
          json = legacy ? "{\"answer\":\"OK\"}" : "{\"answer\":\"OK\",\"receipt_token\":\"grant\"}";
        }
        byte[] reply = json.getBytes(StandardCharsets.UTF_8);
        exchange.sendResponseHeaders(200, reply.length);
        exchange.getResponseBody().write(reply);
      }
      exchange.close();
    });
    upstream.start();
    var knowledge = mock(ChatKnowledgeStore.class);
    when(knowledge.load()).thenReturn(new ChatKnowledgeStore.Knowledge(List.of(), "default"));
    var ai = new NovaSupportClient(mapper, "http://127.0.0.1:" + upstream.getAddress().getPort(), secret);
    controller = new ChatController(history, knowledge, ai, orders,
        mock(SupportProductCatalog.class), new ChatRequestGuard(20, 20, 20, 2));
  }

  @AfterEach void stop() { upstream.stop(0); }

  @Test void gatewayIssuesFreshIdentityAndSignsOnlyScopedReceiptFields() throws Exception {
    var request = new MockHttpServletRequest();
    String existing = UUID.randomUUID().toString();
    var first = controller.reply(new ChatController.ChatMessage("question", null, existing, null, 1, true), request);
    UUID fresh = UUID.fromString(first.conversationId());
    assertNotEquals(existing, fresh.toString());
    var raw = mapper.readTree(requests.getFirst());
    assertEquals(fresh.toString(), raw.get("conversation_id").asText());
    assertTrue(raw.get("first_turn").asBoolean());
    assertEquals(1, raw.get("receipt_version").asInt());
    assertEquals("grant", first.receiptToken());
    var next = controller.reply(new ChatController.ChatMessage("followup", null, fresh.toString(), null, 1, false), request);
    assertEquals(fresh.toString(), next.conversationId());
    assertFalse(mapper.readTree(requests.get(1)).get("first_turn").asBoolean());

    var receipt = new ChatController.Receipt(fresh, first.receiptToken(), "delivered");
    assertEquals(204, controller.receipt(receipt, request).getStatusCode().value());
    var ack = mapper.readTree(requests.get(2));
    assertEquals(3, ack.size());
    assertEquals("delivered", ack.get("kind").asText());
    assertEquals(fresh.toString(), ack.get("conversation_id").asText());
    assertEquals("grant", ack.get("receipt_token").asText());
    receiptStatus = 403;
    assertEquals(400, controller.receipt(receipt, request).getStatusCode().value());
    receiptStatus = 503;
    assertEquals(503, controller.receipt(receipt, request).getStatusCode().value());
    assertEquals(List.of(true, true, true, true, true), signatures);
  }

  @Test void legacyServersAndClientsCanChatWithoutCreatingReceipts() throws Exception {
    legacy = true;
    var request = new MockHttpServletRequest();
    var old = controller.reply(new ChatController.ChatMessage("hello", null), request);
    assertFalse(mapper.readTree(requests.getFirst()).has("receipt_version"));
    assertFalse(mapper.valueToTree(old).has("receiptToken"));
    var modern = controller.reply(new ChatController.ChatMessage("hello", null, null, null, 1, true), request);
    assertEquals("OK", modern.reply());
    assertNull(modern.receiptToken());
    assertTrue(mapper.readTree(requests.get(1)).has("receipt_version"));
    assertFalse(mapper.readTree(requests.get(2)).has("receipt_version"));
    assertEquals(List.of(true, true, true), signatures);
  }

  @Test void localOrderGrantUsesOnlyOpaqueFieldsAndAnOwnedPersistedAnswer() throws Exception {
    var request = new MockHttpServletRequest();
    request.setAttribute(SecurityConstants.USER_ID_ATTRIBUTE, "42");
    var order = mock(OrderResponse.class);
    when(orders.get(42L, "PRIVATE-ORDER")).thenReturn(order);
    when(order.orderNo()).thenReturn("PRIVATE-ORDER");
    when(order.statusLabel()).thenReturn("private status");
    String provisional = UUID.randomUUID().toString();
    var message = new ChatController.ChatMessage("private question", "PRIVATE-ORDER", provisional, null, 1, true);
    var reply = controller.reply(message, request);
    assertNotEquals(provisional, reply.conversationId());
    assertTrue(reply.reply().contains("private status"));
    assertEquals("order-grant", reply.receiptToken());
    verify(history).record("42", message.message(), reply.reply());
    var start = mapper.readTree(requests.getFirst());
    var ready = mapper.readTree(requests.get(1));
    assertEquals(3, start.size());
    assertEquals("order_start", start.get("action").asText());
    assertEquals(reply.conversationId(), start.get("conversation_id").asText());
    assertTrue(start.get("first_turn").asBoolean());
    assertEquals(3, ready.size());
    assertEquals("order_ready", ready.get("action").asText());
    assertEquals(reply.conversationId(), ready.get("conversation_id").asText());
    assertEquals("internal", ready.get("start_ticket").asText());
    assertEquals(List.of(true, true), signatures);

    when(orders.get(42L, "OTHER")).thenThrow(new ResourceNotFoundException("missing"));
    var foreign = new ChatController.ChatMessage("private question", "OTHER", provisional, null, 1, false);
    assertThrows(ResourceNotFoundException.class, () -> controller.reply(foreign, request));
    assertEquals(3, requests.size());
    assertEquals("order_start", mapper.readTree(requests.get(2)).get("action").asText());
    assertThrows(UnauthorizedException.class, () -> controller.reply(foreign, new MockHttpServletRequest()));
    assertEquals(3, requests.size());

    doThrow(new IllegalStateException("save failed")).when(history).record(anyString(), anyString(), anyString());
    assertThrows(IllegalStateException.class, () -> controller.reply(message, request));
    assertEquals(4, requests.size());
    assertEquals("order_start", mapper.readTree(requests.get(3)).get("action").asText());

    reset(history);
    rejectOrderGrant = true;
    assertNull(controller.reply(message, request).receiptToken());
    assertEquals(5, requests.size());
  }

  @Test void capablePollAndConsultationNegotiateHumanReceipts() throws Exception {
    var request = new MockHttpServletRequest();
    request.addHeader("X-Storefront-Human-Receipts", "1");
    UUID conversation = UUID.randomUUID();
    controller.reply(new ChatController.ChatMessage("question", null, conversation.toString(), null, 1, false), request);
    assertTrue(mapper.readTree(requests.getFirst()).get("human_receipts").asBoolean());
    var poll = controller.receiptHandoff(conversation, 1, request);
    assertEquals("staff-grant", poll.getBody().replies().getFirst().receipt_token());
    assertEquals("no-store", poll.getHeaders().getCacheControl());
    var body = mapper.readTree(requests.get(1));
    assertEquals(1, body.get("receipt_version").asInt());
    assertEquals(1, body.get("after_sequence").asInt());
    legacy = true;
    assertNull(controller.receiptHandoff(conversation, 2, request).getBody().replies().getFirst().receipt_token());
    assertFalse(mapper.readTree(requests.get(3)).has("receipt_version"));
    assertEquals(400, controller.receiptHandoff(conversation, -1, request).getStatusCode().value());
    assertEquals(List.of(true, true, true, true), signatures);
  }

}
