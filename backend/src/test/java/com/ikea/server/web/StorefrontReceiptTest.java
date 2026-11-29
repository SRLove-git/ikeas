package com.ikea.server.web;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ikea.server.data.ChatHistoryStore;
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
  private boolean legacy;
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
        byte[] reply = (legacy ? "{\"answer\":\"OK\"}" : "{\"answer\":\"OK\",\"receipt_token\":\"grant\"}")
            .getBytes(StandardCharsets.UTF_8);
        exchange.sendResponseHeaders(200, reply.length);
        exchange.getResponseBody().write(reply);
      }
      exchange.close();
    });
    upstream.start();
    var knowledge = mock(ChatKnowledgeStore.class);
    when(knowledge.load()).thenReturn(new ChatKnowledgeStore.Knowledge(List.of(), "default"));
    var ai = new NovaSupportClient(mapper, "http://127.0.0.1:" + upstream.getAddress().getPort(), secret);
    controller = new ChatController(mock(ChatHistoryStore.class), knowledge, ai, mock(OrderService.class),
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
}
