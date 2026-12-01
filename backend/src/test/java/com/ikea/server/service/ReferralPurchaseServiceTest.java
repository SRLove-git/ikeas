package com.ikea.server.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.baomidou.mybatisplus.core.conditions.Wrapper;
import com.ikea.server.constant.OrderStatus;
import com.ikea.server.entity.Order;
import com.ikea.server.entity.PointLog;
import com.ikea.server.mapper.MemberAccountMapper;
import com.ikea.server.mapper.OrderMapper;
import com.ikea.server.mapper.PointLogMapper;
import com.ikea.server.mapper.ReferralOrderRewardMapper;
import com.ikea.server.test.MybatisTestSupport;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionStatus;

class ReferralPurchaseServiceTest {

  private OrderMapper orderMapper;
  private ReferralOrderRewardMapper rewardMapper;
  private MemberAccountMapper accountMapper;
  private PointLogMapper pointLogMapper;
  private ReferralPurchaseService service;

  @BeforeEach
  void setUp() {
    MybatisTestSupport.initTableInfo(Order.class);
    orderMapper = mock(OrderMapper.class);
    rewardMapper = mock(ReferralOrderRewardMapper.class);
    accountMapper = mock(MemberAccountMapper.class);
    pointLogMapper = mock(PointLogMapper.class);
    PlatformTransactionManager transactionManager = mock(PlatformTransactionManager.class);
    when(transactionManager.getTransaction(any())).thenReturn(mock(TransactionStatus.class));
    service = new ReferralPurchaseService(
        orderMapper, rewardMapper, accountMapper, pointLogMapper, transactionManager);
  }

  @Test
  void completedPaidOrderCreditsFivePercentOfPaidMerchandiseOnce() {
    Order order = order();
    when(orderMapper.pendingReferralRewards()).thenReturn(List.of("O1"));
    when(orderMapper.selectOne(any(Wrapper.class))).thenReturn(order);
    when(rewardMapper.insertOnce(any(), any(), any(), any(), anyInt()))
        .thenReturn(1, 0);

    service.settleCompletedOrders();
    service.settleCompletedOrders();

    verify(rewardMapper, org.mockito.Mockito.times(2))
        .insertOnce("O1", 10L, 20L, new BigDecimal("90.30"), 451);
    verify(accountMapper).creditReferralPoints(10L, 451);
    org.mockito.ArgumentCaptor<PointLog> log = org.mockito.ArgumentCaptor.forClass(PointLog.class);
    verify(pointLogMapper).insert(log.capture());
    assertEquals(451, log.getValue().getChangeAmount());
  }

  @Test
  void unpaidOrderNeverCreditsPoints() {
    Order order = order();
    order.setPaidAt(null);
    when(orderMapper.pendingReferralRewards()).thenReturn(List.of("O1"));
    when(orderMapper.selectOne(any(Wrapper.class))).thenReturn(order);

    service.settleCompletedOrders();

    verify(rewardMapper, never()).insertOnce(any(), any(), any(), any(), anyInt());
    verify(accountMapper, never()).creditReferralPoints(any(), anyInt());
  }

  private static Order order() {
    Order order = new Order();
    order.setOrderNo("O1");
    order.setUserId(20L);
    order.setStatus(OrderStatus.COMPLETED.code());
    order.setPaidAt(LocalDateTime.now());
    order.setReferralInviterId(10L);
    order.setTotalAmount(new BigDecimal("95.20"));
    order.setDeliveryFee(new BigDecimal("4.90"));
    return order;
  }
}
