package com.ikea.server.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class NovaSupportClientTest {
  private HttpServer server;

  @BeforeEach
  void startServer() throws Exception {
    server = HttpServer.create(new InetSocketAddress(0), 0);
  }

  @AfterEach
  void stopServer() {
    server.stop(0);
  }

  @Test
  void handoffPollUsesSignedBuzudEndpointAndParsesReplies() throws Exception {
    AtomicReference<String> body = new AtomicReference<>();
    AtomicReference<String> signature = new AtomicReference<>();
    server.createContext(
        "/v1/integrations/buzud/handoff",
        exchange -> {
          body.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
          signature.set(exchange.getRequestHeaders().getFirst("X-Support-Signature"));
          byte[] response = ("{\"status\":\"claimed\",\"assigned_to\":\"客服小诺\","
              + "\"replies\":[{\"sequence\":2,\"text\":\"正在核实\","
              + "\"time\":\"19:20\",\"agent_name\":\"客服小诺\"}]}")
              .getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().add("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, response.length);
          exchange.getResponseBody().write(response);
          exchange.close();
        });
    server.start();
    var client = new NovaSupportClient(
        new ObjectMapper(), "http://127.0.0.1:" + server.getAddress().getPort(), "test-secret");

    var result = client.handoff("15c63a6b-4623-4692-9019-d2a5ba6298a2", 1);

    assertEquals("claimed", result.status());
    assertEquals("客服小诺", result.assigned_to());
    assertEquals(2, result.replies().getFirst().sequence());
    assertFalse(signature.get().isBlank());
    assertEquals(
        "{\"conversation_id\":\"15c63a6b-4623-4692-9019-d2a5ba6298a2\",\"after_sequence\":1}",
        body.get());
  }
}
