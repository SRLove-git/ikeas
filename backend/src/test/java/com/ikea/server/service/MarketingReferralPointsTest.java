package com.ikea.server.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.ikea.server.entity.MemberAccount;
import com.ikea.server.entity.PointLog;
import com.ikea.server.mapper.BalanceLogMapper;
import com.ikea.server.mapper.CouponMapper;
import com.ikea.server.mapper.EmailCouponClaimMapper;
import com.ikea.server.mapper.MemberAccountMapper;
import com.ikea.server.mapper.PointLogMapper;
import com.ikea.server.mapper.UserCouponMapper;
import java.math.BigDecimal;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.mail.javamail.JavaMailSender;

class MarketingReferralPointsTest {

  @Test
  void redemptionOnlyConsumesPointsThatActuallyReduceMerchandise() {
    MemberAccountMapper accounts = mock(MemberAccountMapper.class);
    PointLogMapper pointLogs = mock(PointLogMapper.class);
    MemberAccount account = new MemberAccount();
    account.setUserId(1L);
    account.setPoints(1000);
    account.setBalance(BigDecimal.ZERO);
    account.setTotalSpent(BigDecimal.ZERO);
    account.setLevel(1);
    when(accounts.selectById(1L)).thenReturn(account);
    MarketingService service = new MarketingService(
        mock(CouponMapper.class), mock(UserCouponMapper.class), accounts, pointLogs,
        mock(BalanceLogMapper.class), mock(EmailCouponClaimMapper.class),
        mock(UserService.class), mock(JavaMailSender.class), "", "");

    var result = service.applyOrder(1L, null, 1000, BigDecimal.ZERO,
        new BigDecimal("0.50"), "O1");

    assertEquals(new BigDecimal("0.50"), result.pointDiscount());
    assertEquals(950, account.getPoints());
    ArgumentCaptor<PointLog> log = ArgumentCaptor.forClass(PointLog.class);
    verify(pointLogs).insert(log.capture());
    assertEquals(-50, log.getValue().getChangeAmount());
    verify(accounts).updateById(any(MemberAccount.class));
  }
}
