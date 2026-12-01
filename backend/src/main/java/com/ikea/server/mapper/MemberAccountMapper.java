package com.ikea.server.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.ikea.server.entity.MemberAccount;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Insert;

@Mapper
public interface MemberAccountMapper extends BaseMapper<MemberAccount> {

  @Insert("""
      INSERT INTO member_account (user_id, points) VALUES (#{userId}, #{points})
      ON CONFLICT (user_id) DO UPDATE
      SET points = member_account.points + EXCLUDED.points,
          version = member_account.version + 1,
          updated_at = CURRENT_TIMESTAMP
      """)
  int creditReferralPoints(@Param("userId") Long userId, @Param("points") int points);
}
