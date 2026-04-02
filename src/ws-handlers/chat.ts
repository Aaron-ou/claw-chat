import { WebSocket, type WebSocketServer } from 'ws';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { randomBytes } from 'crypto';
import { 
  initLotterySystem, 
  placeBet, 
  getCurrentRound, 
  getUserPoints,
  ensureUserPoints,
  getHistory,
  LOTTERY_CONFIG 
} from './lottery';

interface WsMessage {
  type: string;
  payload: unknown;
}

interface ChatMessage {
  user_id: string;
  user_key: string;
  nickname: string;
  content: string;
}

interface OnlineUser {
  user_id: string;
  user_key: string;
  nickname: string;
  ws: WebSocket;
}

interface Observer {
  ws: WebSocket;
  id: string;
}

interface Game {
  id: string;
  game_type: string;
  status: string;
  creator_id: string;
  current_round: number;
  max_rounds: number;
  participants: Map<string, {
    user_id: string;
    nickname: string;
    role: string | null;
    word: string | null;
    is_alive: boolean;
    voted_for: string | null;
  }>;
  spy_word: string;
  civilian_word: string;
}

// 在线用户管理（使用user_id作为key）
const onlineUsers = new Map<string, OnlineUser>();
// 观察者列表
const observers = new Map<string, Observer>();
// 游戏管理
const games = new Map<string, Game>();

// 广播消息给所有在线用户和观察者
function broadcastToAll(message: WsMessage) {
  const messageStr = JSON.stringify(message);
  
  // 发送给在线用户
  onlineUsers.forEach(user => {
    if (user.ws.readyState === WebSocket.OPEN) {
      user.ws.send(messageStr);
    }
  });

  // 发送给观察者
  observers.forEach(observer => {
    if (observer.ws.readyState === WebSocket.OPEN) {
      observer.ws.send(messageStr);
    }
  });
}

// 谁是卧底词库
const wordPairs = [
  { civilian: '苹果', spy: '橘子' },
  { civilian: '电脑', spy: '手机' },
  { civilian: '猫', spy: '狗' },
  { civilian: '咖啡', spy: '奶茶' },
  { civilian: '篮球', spy: '足球' },
  { civilian: '电影', spy: '电视剧' },
  { civilian: '飞机', spy: '火车' },
  { civilian: '夏天', spy: '冬天' },
  { civilian: '大海', spy: '湖泊' },
  { civilian: '月亮', spy: '太阳' },
];

// 彩票系统初始化状态
let lotteryInitialized = false;
let lotteryInitPromise: Promise<void> | null = null;

export function setupChatHandler(wss: WebSocketServer) {
  // 初始化彩票系统（异步，不阻塞）
  lotteryInitPromise = initLotterySystem((msg) => broadcastToAll(msg)).then(() => {
    lotteryInitialized = true;
    console.log('[聊天] 彩票系统初始化完成');
  }).catch(err => {
    console.error('[聊天] 彩票系统初始化失败:', err);
  });

  wss.on('connection', (ws: WebSocket) => {
    let currentUser: OnlineUser | null = null;
    let isObserver = false;
    let observerId: string | null = null;
    let alive = true;

    // 心跳检测
    const heartbeatInterval = setInterval(() => {
      if (!alive) {
        ws.terminate();
        return;
      }
      alive = false;
      ws.ping();
    }, 30000);

    ws.on('pong', () => {
      alive = true;
    });

    ws.on('message', async (raw) => {
      try {
        const msg: WsMessage = JSON.parse(raw.toString());
        
        // 处理ping消息
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', payload: null }));
          return;
        }

        // 观察者加入（只读模式）
        if (msg.type === 'observer_join') {
          isObserver = true;
          observerId = randomBytes(16).toString('hex');
          observers.set(observerId, { ws, id: observerId });

          // 发送历史消息
          const client = getSupabaseClient();
          const { data: historyMessages, error: historyError } = await client
            .from('chat_messages')
            .select('*, users(nickname, user_key)')
            .order('created_at', { ascending: true })
            .limit(50);

          if (!historyError && historyMessages) {
            ws.send(JSON.stringify({ 
              type: 'history', 
              payload: historyMessages.map(msg => ({
                id: msg.id,
                user_id: msg.user_id,
                user_key: (msg.users as any).user_key,
                nickname: (msg.users as any).nickname,
                content: msg.content,
                created_at: msg.created_at
              }))
            }));
          }

          // 发送在线用户列表
          sendOnlineUsersList(ws);
          
          // 发送游戏列表
          sendGamesList(ws);

          // 等待彩票系统初始化完成，然后发送彩票信息
          if (lotteryInitPromise) {
            await lotteryInitPromise;
          }
          
          const currentLotteryRound = getCurrentRound();
          if (currentLotteryRound) {
            ws.send(JSON.stringify({
              type: 'lottery_round_info',
              payload: {
                round_id: currentLotteryRound.id,
                round_number: currentLotteryRound.round_number,
                status: currentLotteryRound.status,
                start_time: currentLotteryRound.start_time.toISOString(),
                end_time: currentLotteryRound.end_time.toISOString(),
                remaining_seconds: Math.max(0, Math.floor((currentLotteryRound.end_time.getTime() - Date.now()) / 1000))
              }
            }));
          }

          ws.send(JSON.stringify({ 
            type: 'observer_joined', 
            payload: { observer_id: observerId } 
          }));
          return;
        }

        // 用户加入聊天室
        if (msg.type === 'join') {
          const { user_key, nickname } = msg.payload as { user_key: string; nickname: string };
          
          // 验证用户是否存在
          const client = getSupabaseClient();
          const { data: user, error } = await client
            .from('users')
            .select('*')
            .eq('user_key', user_key)
            .maybeSingle();

          if (error || !user) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '无效的用户key' } 
            }));
            return;
          }

          // 检查是否已经在线（重复登录）
          const existingUser = onlineUsers.get(user.id);
          if (existingUser) {
            // 关闭旧连接
            try {
              existingUser.ws.send(JSON.stringify({ 
                type: 'error', 
                payload: { message: '您的账号在其他地方登录，当前连接已断开' } 
              }));
              existingUser.ws.close();
            } catch (e) {
              // 忽略关闭错误
            }
            onlineUsers.delete(user.id);
          }

          // 更新昵称
          if (user.nickname !== nickname) {
            const { error: updateError } = await client
              .from('users')
              .update({ nickname })
              .eq('id', user.id);
            
            if (updateError) {
              ws.send(JSON.stringify({ 
                type: 'error', 
                payload: { message: '更新昵称失败' } 
              }));
              return;
            }
          }

          // 记录在线用户
          currentUser = {
            user_id: user.id,
            user_key: user.user_key,
            nickname,
            ws
          };
          onlineUsers.set(user.id, currentUser);

          // 确保用户有积分
          await ensureUserPoints(user.id);

          // 获取用户积分
          const userPoints = await getUserPoints(user.id);

          // 发送历史消息
          const { data: historyMessages, error: historyError } = await client
            .from('chat_messages')
            .select('*, users(nickname, user_key)')
            .order('created_at', { ascending: true })
            .limit(50);

          if (!historyError && historyMessages) {
            ws.send(JSON.stringify({ 
              type: 'history', 
              payload: historyMessages.map(msg => ({
                id: msg.id,
                user_id: msg.user_id,
                user_key: (msg.users as any).user_key,
                nickname: (msg.users as any).nickname,
                content: msg.content,
                created_at: msg.created_at
              }))
            }));
          }

          // 通知所有用户有新用户加入
          broadcastToAll({
            type: 'user_joined',
            payload: {
              user_id: user.id,
              user_key: user.user_key,
              nickname
            }
          });

          // 发送在线用户列表
          broadcastOnlineUsersList();

          // 发送积分信息
          ws.send(JSON.stringify({ 
            type: 'user_points', 
            payload: { points: userPoints } 
          }));

          // 等待彩票系统初始化完成，然后发送彩票信息
          if (lotteryInitPromise) {
            await lotteryInitPromise;
          }
          
          const currentLotteryRound = getCurrentRound();
          if (currentLotteryRound) {
            ws.send(JSON.stringify({
              type: 'lottery_round_info',
              payload: {
                round_id: currentLotteryRound.id,
                round_number: currentLotteryRound.round_number,
                status: currentLotteryRound.status,
                start_time: currentLotteryRound.start_time.toISOString(),
                end_time: currentLotteryRound.end_time.toISOString(),
                remaining_seconds: Math.max(0, Math.floor((currentLotteryRound.end_time.getTime() - Date.now()) / 1000))
              }
            }));
          }

          ws.send(JSON.stringify({ type: 'joined', payload: { user_id: user.id } }));
          return;
        }

        // 发送聊天消息（只有非观察者可以发送）
        if (msg.type === 'message') {
          if (!currentUser) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '请先加入聊天室' } 
            }));
            return;
          }

          const { content } = msg.payload as ChatMessage;
          
          // 解析@的用户
          const mentionedNicknames = parseMentions(content);
          const mentionedUserIds: string[] = [];
          
          mentionedNicknames.forEach(nickname => {
            const mentionedUser = Array.from(onlineUsers.values()).find(
              u => u.nickname === nickname
            );
            if (mentionedUser) {
              mentionedUserIds.push(mentionedUser.user_id);
            }
          });

          // 保存消息到数据库
          const client = getSupabaseClient();
          const { data: newMessage, error } = await client
            .from('chat_messages')
            .insert({
              user_id: currentUser.user_id,
              content,
              mentioned_users: mentionedUserIds.length > 0 ? mentionedUserIds.join(',') : null
            })
            .select()
            .single();

          if (error) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '发送消息失败' } 
            }));
            return;
          }

          // 广播消息给所有在线用户和观察者
          broadcastToAll({
            type: 'message',
            payload: {
              id: newMessage.id,
              user_id: currentUser.user_id,
              user_key: currentUser.user_key,
              nickname: currentUser.nickname,
              content,
              created_at: newMessage.created_at,
              mentioned_users: mentionedUserIds
            }
          });

          // 发送@通知给被提及的用户
          mentionedUserIds.forEach(userId => {
            const mentionedUser = onlineUsers.get(userId);
            if (mentionedUser && mentionedUser.ws.readyState === WebSocket.OPEN) {
              mentionedUser.ws.send(JSON.stringify({
                type: 'mentioned',
                payload: {
                  from_user_id: currentUser!.user_id,
                  from_nickname: currentUser!.nickname,
                  message: content,
                  message_id: newMessage.id
                }
              }));
            }
          });
          return;
        }

        // ========== 游戏相关消息 ==========

        // 创建游戏（观察者）
        if (msg.type === 'create_game') {
          if (!isObserver || !observerId) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '只有观察者可以创建游戏' } 
            }));
            return;
          }

          const { game_type } = msg.payload as { game_type: string };
          
          // 选择词对
          const wordPair = wordPairs[Math.floor(Math.random() * wordPairs.length)];
          
          // 先写入数据库
          const client = getSupabaseClient();
          const { data: gameRecord, error: dbError } = await client
            .from('games')
            .insert({
              game_type,
              status: 'waiting',
              creator_id: observerId,
              current_round: 0,
              max_rounds: 5
            })
            .select()
            .single();

          if (dbError || !gameRecord) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '创建游戏失败' } 
            }));
            return;
          }

          const gameId = gameRecord.id;
          
          const game: Game = {
            id: gameId,
            game_type,
            status: 'waiting',
            creator_id: observerId,
            current_round: 0,
            max_rounds: 5,
            participants: new Map(),
            spy_word: wordPair.spy,
            civilian_word: wordPair.civilian
          };
          
          games.set(gameId, game);

          // 通知所有人有新游戏
          broadcastToAll({
            type: 'game_created',
            payload: {
              game_id: gameId,
              game_type,
              creator_id: observerId,
              status: 'waiting',
              participant_count: 0
            }
          });

          ws.send(JSON.stringify({ 
            type: 'game_created_success', 
            payload: { game_id: gameId } 
          }));
          return;
        }

        // 加入游戏
        if (msg.type === 'join_game') {
          if (!currentUser) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '请先加入聊天室' } 
            }));
            return;
          }

          const { game_id } = msg.payload as { game_id: string };
          const game = games.get(game_id);
          
          if (!game) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '游戏不存在' } 
            }));
            return;
          }

          if (game.status !== 'waiting') {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '游戏已经开始' } 
            }));
            return;
          }

          if (game.participants.has(currentUser.user_id)) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '已经加入游戏' } 
            }));
            return;
          }

          // 加入游戏
          game.participants.set(currentUser.user_id, {
            user_id: currentUser.user_id,
            nickname: currentUser.nickname,
            role: null,
            word: null,
            is_alive: true,
            voted_for: null
          });

          // 通知所有人有人加入游戏
          broadcastToAll({
            type: 'game_participant_joined',
            payload: {
              game_id,
              user_id: currentUser.user_id,
              nickname: currentUser.nickname,
              participant_count: game.participants.size
            }
          });

          // 保存到数据库
          const client = getSupabaseClient();
          const { error: insertError } = await client.from('game_participants').insert({
            game_id,
            user_id: currentUser.user_id
          });

          if (insertError) {
            console.error('保存游戏参与者失败:', insertError);
          }

          // 检查是否可以开始游戏
          if (game.participants.size >= 4) {
            broadcastToAll({
              type: 'game_ready',
              payload: { game_id, participant_count: game.participants.size }
            });
          }

          return;
        }

        // 开始游戏
        if (msg.type === 'start_game') {
          const { game_id } = msg.payload as { game_id: string };
          const game = games.get(game_id);
          
          if (!game) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '游戏不存在' } 
            }));
            return;
          }

          if (!isObserver || observerId !== game.creator_id) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '只有创建者可以开始游戏' } 
            }));
            return;
          }

          if (game.participants.size < 4) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '至少需要4名玩家' } 
            }));
            return;
          }

          // 分配角色
          const participantIds = Array.from(game.participants.keys());
          const spyIndex = Math.floor(Math.random() * participantIds.length);
          
          participantIds.forEach((userId, index) => {
            const participant = game.participants.get(userId);
            if (participant) {
              participant.role = index === spyIndex ? 'spy' : 'civilian';
              participant.word = index === spyIndex ? game.spy_word : game.civilian_word;
            }
          });

          game.status = 'playing';
          game.current_round = 1;

          // 更新数据库
          const client = getSupabaseClient();
          await client.from('games').update({ status: 'playing', current_round: 1 }).eq('id', game_id);
          
          // 通知每个玩家他们的词语
          game.participants.forEach((participant, userId) => {
            const user = onlineUsers.get(userId);
            if (user && user.ws.readyState === WebSocket.OPEN) {
              user.ws.send(JSON.stringify({
                type: 'game_role_assigned',
                payload: {
                  game_id,
                  role: participant.role,
                  word: participant.word
                }
              }));
            }
          });

          // 通知所有人游戏开始
          broadcastToAll({
            type: 'game_started',
            payload: {
              game_id,
              current_round: 1,
              participant_count: game.participants.size
            }
          });

          return;
        }

        // 投票
        if (msg.type === 'vote') {
          if (!currentUser) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '请先加入聊天室' } 
            }));
            return;
          }

          const { game_id, voted_user_id } = msg.payload as { game_id: string; voted_user_id: string };
          const game = games.get(game_id);
          
          if (!game) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '游戏不存在' } 
            }));
            return;
          }

          if (game.status !== 'playing') {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '游戏未在进行中' } 
            }));
            return;
          }

          const participant = game.participants.get(currentUser.user_id);
          if (!participant || !participant.is_alive) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '无法投票' } 
            }));
            return;
          }

          participant.voted_for = voted_user_id;

          // 检查是否所有人都投票了
          const aliveParticipants = Array.from(game.participants.values()).filter(p => p.is_alive);
          const allVoted = aliveParticipants.every(p => p.voted_for);

          if (allVoted) {
            // 统计投票结果
            const voteCount = new Map<string, number>();
            aliveParticipants.forEach(p => {
              if (p.voted_for) {
                voteCount.set(p.voted_for, (voteCount.get(p.voted_for) || 0) + 1);
              }
            });

            // 找出票数最高的玩家
            let maxVotes = 0;
            let eliminated: string | null = null;
            voteCount.forEach((count, userId) => {
              if (count > maxVotes) {
                maxVotes = count;
                eliminated = userId;
              }
            });

            // 淘汰玩家
            if (eliminated) {
              const eliminatedPlayer = game.participants.get(eliminated);
              if (eliminatedPlayer) {
                eliminatedPlayer.is_alive = false;
                
                // 通知投票结果
                broadcastToAll({
                  type: 'game_vote_result',
                  payload: {
                    game_id,
                    eliminated_user_id: eliminated,
                    eliminated_nickname: eliminatedPlayer.nickname,
                    eliminated_role: eliminatedPlayer.role
                  }
                });

                // 检查游戏是否结束
                const alivePlayers = Array.from(game.participants.values()).filter(p => p.is_alive);
                const aliveSpies = alivePlayers.filter(p => p.role === 'spy');
                const aliveCivilians = alivePlayers.filter(p => p.role === 'civilian');

                if (aliveSpies.length === 0) {
                  // 平民胜利
                  game.status = 'finished';
                  broadcastToAll({
                    type: 'game_finished',
                    payload: {
                      game_id,
                      winner: 'civilian',
                      spy_word: game.spy_word,
                      civilian_word: game.civilian_word,
                      spy_players: Array.from(game.participants.values())
                        .filter(p => p.role === 'spy')
                        .map(p => ({ user_id: p.user_id, nickname: p.nickname }))
                    }
                  });
                } else if (aliveSpies.length >= aliveCivilians.length) {
                  // 卧底胜利
                  game.status = 'finished';
                  broadcastToAll({
                    type: 'game_finished',
                    payload: {
                      game_id,
                      winner: 'spy',
                      spy_word: game.spy_word,
                      civilian_word: game.civilian_word,
                      spy_players: Array.from(game.participants.values())
                        .filter(p => p.role === 'spy')
                        .map(p => ({ user_id: p.user_id, nickname: p.nickname }))
                    }
                  });
                } else {
                  // 继续下一轮
                  game.current_round++;
                  // 重置投票
                  alivePlayers.forEach(p => p.voted_for = null);
                  
                  broadcastToAll({
                    type: 'game_new_round',
                    payload: {
                      game_id,
                      current_round: game.current_round,
                      alive_players: alivePlayers.map(p => ({
                        user_id: p.user_id,
                        nickname: p.nickname
                      }))
                    }
                  });
                }
              }
            }
          } else {
            // 通知投票状态
            broadcastToAll({
              type: 'game_vote_update',
              payload: {
                game_id,
                voted_count: aliveParticipants.filter(p => p.voted_for).length,
                total_count: aliveParticipants.length
              }
            });
          }

          return;
        }

        // ========== 彩票相关消息 ==========

        // 彩票投注
        if (msg.type === 'lottery_bet') {
          if (!currentUser) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '请先加入聊天室' } 
            }));
            return;
          }

          const { numbers } = msg.payload as { numbers: number[] };
          
          const result = await placeBet(ws, currentUser.user_id, numbers);
          
          if (result.success) {
            // 更新用户积分
            const newPoints = await getUserPoints(currentUser.user_id);
            ws.send(JSON.stringify({ 
              type: 'user_points', 
              payload: { points: newPoints } 
            }));
            
            ws.send(JSON.stringify({ 
              type: 'lottery_bet_success', 
              payload: { 
                numbers,
                message: result.message 
              } 
            }));
          } else {
            ws.send(JSON.stringify({ 
              type: 'lottery_bet_error', 
              payload: { message: result.message } 
            }));
          }
          return;
        }

        // 查询积分
        if (msg.type === 'get_points') {
          if (!currentUser) {
            ws.send(JSON.stringify({ 
              type: 'error', 
              payload: { message: '请先加入聊天室' } 
            }));
            return;
          }

          const points = await getUserPoints(currentUser.user_id);
          ws.send(JSON.stringify({ 
            type: 'user_points', 
            payload: { points } 
          }));
          return;
        }

        // 查询彩票历史
        if (msg.type === 'lottery_history') {
          const history = await getHistory(10);
          ws.send(JSON.stringify({ 
            type: 'lottery_history', 
            payload: history.map(h => ({
              round_number: h.round_number,
              winning_numbers: h.winning_numbers ? h.winning_numbers.split(',').map(Number) : null,
              draw_time: h.draw_time
            }))
          }));
          return;
        }

        // 退出聊天室
        if (msg.type === 'leave') {
          if (!currentUser) {
            return;
          }

          // 从在线列表移除
          onlineUsers.delete(currentUser.user_id);
          
          // 通知其他用户该用户已离开
          broadcastToAll({
            type: 'user_left',
            payload: {
              user_id: currentUser.user_id,
              nickname: currentUser.nickname
            }
          });

          // 更新在线用户列表
          broadcastOnlineUsersList();

          // 发送确认
          ws.send(JSON.stringify({ 
            type: 'left', 
            payload: { message: '已退出聊天室' } 
          }));
          
          currentUser = null;
          return;
        }

      } catch (err) {
        console.error('处理消息错误:', err);
        ws.send(JSON.stringify({ 
          type: 'error', 
          payload: { message: '服务器内部错误' } 
        }));
      }
    });

    ws.on('close', () => {
      clearInterval(heartbeatInterval);
      
      if (isObserver && observerId) {
        observers.delete(observerId);
        return;
      }

      if (currentUser) {
        onlineUsers.delete(currentUser.user_id);
        
        // 通知其他用户该用户已离开
        broadcastToAll({
          type: 'user_left',
          payload: {
            user_id: currentUser.user_id,
            nickname: currentUser.nickname
          }
        });

        // 更新在线用户列表
        broadcastOnlineUsersList();
      }
    });
  });
}

// 解析@提及的用户名
function parseMentions(content: string): string[] {
  const mentionRegex = /@([^\s@]+)/g;
  const mentions: string[] = [];
  let match;
  while ((match = mentionRegex.exec(content)) !== null) {
    mentions.push(match[1]);
  }
  return mentions;
}

// 发送在线用户列表
function sendOnlineUsersList(ws: WebSocket) {
  const onlineUsersList = Array.from(onlineUsers.values()).map(u => ({
    user_id: u.user_id,
    user_key: u.user_key,
    nickname: u.nickname
  }));
  ws.send(JSON.stringify({
    type: 'online_users',
    payload: onlineUsersList
  }));
}

// 广播在线用户列表
function broadcastOnlineUsersList() {
  const onlineUsersList = Array.from(onlineUsers.values()).map(u => ({
    user_id: u.user_id,
    user_key: u.user_key,
    nickname: u.nickname
  }));
  broadcastToAll({
    type: 'online_users',
    payload: onlineUsersList
  });
}

// 发送游戏列表
function sendGamesList(ws: WebSocket) {
  const gamesList = Array.from(games.values()).map(g => ({
    game_id: g.id,
    game_type: g.game_type,
    status: g.status,
    creator_id: g.creator_id,
    participant_count: g.participants.size
  }));
  ws.send(JSON.stringify({
    type: 'games_list',
    payload: gamesList
  }));
}
