// ZDB 시제품: 트리 + 열 분리 + 부모 예측 + zstd 블록, 12바이트 해시 색인, 저널, 흘려 접기.
#include <cstdint>
#include <cstring>
#include <cstdlib>
#include <vector>
#include <algorithm>
#include <unordered_map>
#include <string>
#include <wasm_simd128.h>
#define ZSTD_STATIC_LINKING_ONLY
#include <zstd.h>
#include "common/xxhash.h"
#define X(n) __attribute__((export_name(#n)))
typedef uint8_t u8;typedef uint16_t u16;typedef uint32_t u32;typedef uint64_t u64;typedef int16_t i16;using std::vector;
struct Rec{u8 lab;u8 kind;i16 v;i16 d;};
static u64 Z[2][256];static u8 TX[16][8][256];static u8 CO[8][8];
struct Vec{u64 h[8];};
struct ZS{alignas(16) u64 h[8];};static ZS ZT[15+1][2][256];
static inline void xs(Vec&v,int c,int p,int s){const u64*z=ZT[s][c][p].h;for(int i=0;i<8;i+=2)wasm_v128_store(v.h+i,wasm_v128_xor(wasm_v128_load(v.h+i),wasm_v128_load(z+i)));}
static inline u64 mn(const Vec&v){u64 m=v.h[0];for(int i=1;i<8;i++)m=v.h[i]<m?v.h[i]:m;return m;}
static inline u64 mix(u64 h,int rule,int w){h^=0x9e3779b97f4a7c15ull*(rule*32+w+1);h*=0xbf58476d1ce4e5b9ull;h^=h>>32;h*=0x94d049bb133111ebull;return h^h>>29;}
static void tx(int t,int x,int y,int s,int&a,int&b){switch(t){case 1:a=y;b=s-x;break;case 2:a=s-x;b=s-y;break;case 3:a=s-y;b=x;break;case 4:a=x;b=s-y;break;case 5:a=s-x;b=y;break;case 6:a=y;b=x;break;case 7:a=s-y;b=s-x;break;default:a=x;b=y;}}
X(init) void init(){u64 s=0x243f6a8885a308d3ull;for(auto&r:Z)for(auto&z:r){s+=0x9e3779b97f4a7c15ull;z=XXH64(&s,8,0x13198a2e03707344ull);}
 for(int w=0;w<16;w++)for(int t=0;t<8;t++)for(int x=0;x<16;x++)for(int y=0;y<16;y++){int a=0,b=0;if(x<=w&&y<=w)tx(t,x,y,w,a,b);TX[w][t][x<<4|y]=a<<4|b;for(int c=0;c<2;c++)ZT[w][c][x<<4|y].h[t]=Z[c][a<<4|b];}
 for(int a=0;a<8;a++)for(int b=0;b<8;b++)for(int k=0;k<8;k++)if(TX[14][k][18]==TX[14][a][TX[14][b][18]])CO[a][b]=k;}
X(al) void*al(size_t n){return malloc(n);} X(fr) void fr(void*p){free(p);}
X(heap) u32 heap(){return __builtin_wasm_memory_size(0);}
// ── 색인: 12B 칸
struct Slot{u32 a,b,c;}; // a=지문 하위32, b=지문 상위16<<16 | 1(있음) | 글<<1 | kind<<2 | labcode..., c=값|깊이
struct Index{Slot*t=nullptr;u32 cap=0,n=0;u32 clash=0;
 static u8 lc(u8 l){return l==119?1:l==108?2:l==255?3:l==0?0:l==100?4:l==33?5:l==120?6:7;}
 void init(u32 k){free(t);cap=u32(k/0.86)+1024;t=(Slot*)calloc(cap+64,12);n=0;}
 inline Slot*find(u64 h,bool&hit)const{u32 i=u32((u64(u32(h>>32))*cap)>>32);u32 a=u32(h),b=u32(h>>32)<<16;for(;;i=i+1==cap+64?0:i+1){Slot&s=t[i];if(!(s.b&1)){hit=false;return &s;}if(s.a==a&&(s.b&0xffff0000u)==b){hit=true;return &s;}}}
 static inline void put(Slot*s,u64 h,const Rec&r){s->a=u32(h);s->b=u32(h>>32)<<16|1|(r.kind>5?2:0)|u32(r.kind>5?5:r.kind)<<2|u32(r.lab)<<8;s->c=u16(r.v)|u32(u16(r.d))<<16;}
 static inline Rec get(const Slot*s){return Rec{u8(s->b>>8),u8((s->b&2)?6:(s->b>>2&7)),i16(s->c),i16(s->c>>16)};}
};
static Index IX;
// ── 쓰기
static const int BL=65536;
struct Out{vector<u8> f;vector<u8> s[5];int cnt=0;u32 nodes=0;ZSTD_CCtx*c=ZSTD_createCCtx();int level=9;double raw=0;
 static void vi(vector<u8>&o,u32 x){while(x>127){o.push_back(x&127|128);x>>=7;}o.push_back(x);}
 void u4(u32 x){f.insert(f.end(),(u8*)&x,(u8*)&x+4);}
 void flush(){if(!cnt)return;size_t at=f.size();u4(cnt);for(int i=0;i<5;i++){u4(s[i].size());u4(0);}u4(0);for(int i=0;i<5;i++){size_t b=ZSTD_compressBound(s[i].size()),o=f.size();f.resize(o+b);size_t k=ZSTD_compressCCtx(c,&f[o],b,s[i].data(),s[i].size(),level);f.resize(o+k);u32 q=k;memcpy(&f[at+8+8*i],&q,4);s[i].clear();}u32 x=XXH64(&f[at+48],f.size()-at-48,0);memcpy(&f[at+44],&x,4);cnt=0;}
 inline void node(const Rec&r,u8 mv,u32 kids,bool root,const Rec&p){int pl=root?0:p.lab;int c=r.kind<5?3:r.lab==(pl==108?119:108)?0:r.lab==119?1:r.lab==108?2:3;int e=root?r.v:r.v+p.v;int vf=e==-1?0:e==0?1:2;u32 k=kids<15?kids:15;s[0].push_back(c|vf<<2|k<<4);s[1].push_back(mv);if(vf==2)vi(s[2],(u32(e)<<1)^u32(e>>31));vi(s[3],u16(r.d));if(c==3){s[4].push_back(r.lab);s[4].push_back(r.kind);}if(k==15)vi(s[4],kids-15);nodes++;if(++cnt==BL)flush();}
};
static vector<u8> FILEV;static vector<u8> ROOTS;static vector<u8> TEXTS; // 글: u32 노드순번,u16 길이,바이트
static u32 NN;
static void seal(Out&o){o.flush();vector<u8> t(ZSTD_compressBound(TEXTS.size()));size_t k=ZSTD_compress(t.data(),t.size(),TEXTS.data(),TEXTS.size(),9);u32 h[6]={0x3142445a,o.nodes,(u32)ROOTS.size(),(u32)TEXTS.size(),(u32)k,0};FILEV.clear();FILEV.reserve(o.f.size()+k+ROOTS.size()+32);FILEV.insert(FILEV.end(),(u8*)h,(u8*)(h+6));FILEV.insert(FILEV.end(),ROOTS.begin(),ROOTS.end());FILEV.insert(FILEV.end(),t.begin(),t.begin()+k);FILEV.insert(FILEV.end(),o.f.begin(),o.f.end());NN=o.nodes;ZSTD_freeCCtx(o.c);}
X(fptr) u8*fptr(){return FILEV.data();} X(flen) u32 flen(){return FILEV.size();}
// ── 읽기
struct In{const u8*p,*e;const u8*rt;vector<u8> tx;vector<u8> s[5];const u8*q[5];u32 cnt=0,n=0;ZSTD_DCtx*d=ZSTD_createDCtx();bool bad=false;
 In(const u8*f,u32 len){u32 h[6];memcpy(h,f,24);n=h[1];rt=f+24;tx.resize(h[3]);ZSTD_decompressDCtx(d,tx.data(),h[3],rt+h[2],h[4]);p=rt+h[2]+h[4];e=f+len;}
 ~In(){ZSTD_freeDCtx(d);}
 void block(){u32 h[12];memcpy(h,p,48);const u8*z=p+48;size_t tot=0;for(int i=0;i<5;i++)tot+=h[2+2*i];if(u32(XXH64(z,tot,0))!=h[11])bad=true;for(int i=0;i<5;i++){s[i].resize(h[1+2*i]+8);if(ZSTD_decompressDCtx(d,s[i].data(),h[1+2*i],z,h[2+2*i])!=h[1+2*i])bad=true;z+=h[2+2*i];q[i]=s[i].data();}p=z;cnt=h[0];}
 static inline u32 vi(const u8*&q){u32 x=*q++;if(x<128)return x;x&=127;for(int s=7;;s+=7){u32 b=*q++;x|=(b&127)<<s;if(b<128)return x;}}
 inline void node(Rec&r,u8&mv,u32&kids,bool root,const Rec&p){if(!cnt)block();cnt--;u8 h=*q[0]++;mv=*q[1]++;int pl=root?0:p.lab;int vf=h>>2&3,e=vf==0?-1:0;if(vf==2){u32 z=vi(q[2]);e=int(z>>1)^-int(z&1);}r.v=root?e:e-p.v;r.d=i16(vi(q[3]));r.kind=5;int c=h&3;r.lab=c==0?(pl==108?119:108):c==1?119:108;if(c==3){r.lab=*q[4]++;r.kind=*q[4]++;}kids=h>>4;if(kids==15)kids+=vi(q[4]);}
};
struct Lv{Vec v;Rec r;u32 left;u16 n;u8 s,rule;};
// 노드를 DFS 로 훑는다. F(깊이, Lv, 수, 루트돌, 자식 수)
template<class F>static bool walk(const u8*f,u32 len,F&&fn){In in(f,len);const u8*rt=in.rt;static Lv st[512];int d=-1;static const Rec z{0,0,0,0};const u8*tp=in.tx.data(),*te=tp+in.tx.size();
 for(u32 i=0;i<in.n;i++){u8 mv;u32 kids;const u8*rs=nullptr;if(d<0){Lv&L=st[0];in.node(L.r,mv,kids,true,z);L.rule=rt[0];L.s=rt[1]-1;L.n=rt[2];rs=rt+3;rt+=3+L.n;memset(&L.v,0,64);int nb=(L.n+1)/2;for(int j=0;j<L.n;j++)xs(L.v,j<nb?0:1,rs[j],L.s);d=0;}
  else{Lv&P=st[d],&L=st[d+1];P.left--;in.node(L.r,mv,kids,false,P.r);L.v=P.v;L.s=P.s;L.rule=P.rule;L.n=P.n+1;xs(L.v,P.n&1,mv,L.s);d++;}
  st[d].left=kids;const u8*tx=nullptr;u32 tl=0;if(tp<te){u32 at;memcpy(&at,tp,4);if(at==i){u16 q;memcpy(&q,tp+4,2);tx=tp+6;tl=q;tp+=6+q;st[d].r.kind=6;}}
  fn(i,d,st,mv,rs,kids,tx,tl);while(d>=0&&!st[d].left)d--;}
 return !in.bad&&in.p==in.e;}
X(openf) int openf(u8*f,u32 len){u32 n;memcpy(&n,f+4,4);IX.init(n);IX.clash=0;bool ok=walk(f,len,[](u32,int d,Lv*st,u8,const u8*,u32,const u8*,u32){Lv&L=st[d];u64 h=mix(mn(L.v),L.rule,L.s);bool hit;Slot*s=IX.find(h,hit);if(hit)IX.clash++;Index::put(s,h,L.r);IX.n++;});return ok?int(IX.n):-1;}
X(decodeonly) int decodeonly(u8*f,u32 len){u32 x=0;walk(f,len,[&](u32,int d,Lv*st,u8,const u8*,u32,const u8*,u32){x+=u32(mn(st[d].v));});return x;}
X(clash) u32 clash(){return IX.clash;} X(ixbytes) u32 ixbytes(){return IX.cap*12;}
// ── 옛 DB 흘려 읽기(LZ4)
struct L4{const u8*b,*e;u8*w;size_t W=65536;size_t len=0;bool bc,done=false;
 L4(const u8*f,size_t n){b=f;e=f+n;u8 g=b[4];bc=g&16;b+=6+(g&8?8:0)+(g&1?4:0)+1;w=(u8*)malloc(W+(4<<20)+64);}
 ~L4(){free(w);}
 size_t next(){if(len){if(len>=W)memmove(w,w+len,W);else memmove(w,w+len,W);}u32 bs;memcpy(&bs,b,4);b+=4;if(!bs){done=true;return len=0;}u32 n=bs&0x7fffffff;const u8*p=b,*q=b+n;b=q+(bc?4:0);u8*o=w+W;if(bs>>31){memcpy(o,p,n);return len=n;}
  while(p<q){u8 t=*p++;size_t l=t>>4;u8 x;if(l==15)do l+=x=*p++;while(x==255);memcpy(o,p,l);o+=l;p+=l;if(p>=q)break;size_t of=p[0]|p[1]<<8;p+=2;size_t m=t&15;if(m==15)do m+=x=*p++;while(x==255);m+=4;const u8*s=o-of;if(of>=m){memcpy(o,s,m);o+=m;}else while(m--)*o++=*s++;}
  return len=o-(w+W);}
};
template<class F>static u32 legacy(const u8*f,size_t n,F&&fn){L4 z(f,n);vector<u8> buf;size_t bp=0;auto need=[&](size_t k){while(buf.size()-bp<k&&!z.done){size_t l=z.next();if(!l)break;if(bp){buf.erase(buf.begin(),buf.begin()+bp);bp=0;}buf.insert(buf.end(),z.w+65536,z.w+65536+l);}};need(4);u32 N;memcpy(&N,&buf[0],4);bp=4;u32 k=0;for(u32 i=0;i<N;i++){if(buf.size()-bp<140000)need(140000);u16 kl,rl;memcpy(&kl,&buf[bp],2);const u8*K=&buf[bp+2];memcpy(&rl,K+kl,2);const u8*R=K+kl+2;bp+=4+kl+rl;if(!K[1]||K[1]!=K[2]||K[1]>16)continue;fn(k++,K,(kl-3)/2,R,rl);}return k;}
struct HT{u64*k;u32*v;u32 m;HT(u32 n){u32 c=1;while(c<n/0.75)c<<=1;m=c-1;k=(u64*)calloc(c,8);v=(u32*)malloc(c*4ul);}~HT(){free(k);free(v);}int find(u64 h){for(u32 i=h>>20&m;;i=(i+1)&m){if(!k[i])return -1;if(k[i]==h)return v[i];}}void set(u64 h,u32 x){u32 i=h>>20&m;while(k[i])i=(i+1)&m;k[i]=h;v[i]=x;}};
static u64 DG[2];static inline void dig(const u8*key,u32 kl,const u8*r,u32 rl){static u8 b[70000];memcpy(b,key,kl);memcpy(b+kl,r,rl);DG[0]+=XXH64(b,kl+rl,1);DG[1]+=XXH64(b,kl+rl,2);}
X(dg) u64 dg(int i){return DG[i];}
X(legacydig) u32 legacydig(u8*f,u32 n){DG[0]=DG[1]=0;return legacy(f,n,[](u32,const u8*K,int m,const u8*R,u16 rl){dig(K,3+2*m,R,rl);});}
// 두 번 흘려 읽어 옮긴다: 1) 해시 색인 2) 부모 찾기 → DFS 로 적기
X(import) int import_(u8*f,u32 len,int level){u32 N=0;{L4 z(f,len);z.next();memcpy(&N,z.w+65536,4);}
 u64*H0=(u64*)malloc(N*8ul);Rec*rec=(Rec*)malloc(N*sizeof(Rec));u32 n;std::unordered_map<u32,std::string> txt,rst;int*par=(int*)malloc(N*4ul);u8*ct=(u8*)malloc(N),*ms=(u8*)malloc(N);u32 dup=0;
 {HT t(N);n=legacy(f,len,[&](u32 i,const u8*K,int m,const u8*R,u16 rl){Vec v{};int s=K[1]-1,nb=(m+1)/2;for(int j=0;j<m;j++)xs(v,j<nb?0:1,K[3+2*j]<<4|K[4+2*j],s);H0[i]=v.h[0];u64 h=mix(mn(v),K[0],s)|1;if(t.find(h)>=0)dup++;t.set(h,i);Rec r{0,(u8)(rl>5?6:rl),0,0};if(rl)r.lab=R[0];if(rl>=3)memcpy(&r.v,R+1,2);if(rl>=5)memcpy(&r.d,R+3,2);rec[i]=r;if(rl>5)txt[i]=std::string((const char*)R+5,rl-5);});
 if(dup)return -2;
 legacy(f,len,[&](u32 i,const u8*K,int m,const u8*R,u16){Vec v{};int s=K[1]-1,nb=(m+1)/2,B=m&1;for(int j=0;j<m;j++)xs(v,j<nb?0:1,K[3+2*j]<<4|K[4+2*j],s);int best=-1,bd=1<<30,bp=0;for(int j=B?0:nb,e=B?nb:m;j<e;j++){int p=K[3+2*j]<<4|K[4+2*j];Vec q=v;xs(q,!B,p,s);int k=t.find(mix(mn(q),K[0],s)|1);if(k<0)continue;int d=abs(rec[i].v+rec[k].v)+(rec[k].kind?0:50000);if(d<bd){bd=d;best=k;bp=p;}}
  par[i]=best;ms[i]=bp;if(best>=0){Vec q=v;xs(q,!B,bp,s);int c=0;while(c<8&&q.h[c]!=H0[best])c++;ct[i]=c;}else{std::string r;r+=char(K[0]);r+=char(K[1]);r+=char(m);for(int j=0;j<m;j++)r+=char(K[3+2*j]<<4|K[4+2*j]);rst[i]=r;}});}
 free(H0);u32*cn=(u32*)calloc(n+2,4);for(u32 i=0;i<n;i++)if(par[i]>=0)cn[par[i]+2]++;for(u32 i=0;i<n;i++)cn[i+2]+=cn[i+1];u32*kd=(u32*)malloc(n*4ul);for(u32 i=0;i<n;i++)if(par[i]>=0)kd[cn[par[i]+1]++]=i;u8*A=(u8*)calloc(n,1);Out o;o.level=level;ROOTS.clear();TEXTS.clear();vector<std::pair<u32,u32>> st;static const Rec z{0,0,0,0};
 auto ent=[&](u32 i){u32 a=cn[i],b=cn[i+1];for(u32 c=a;c<b;c++){u32 k=kd[c];A[k]=CO[A[i]][ct[k]];}if(b-a>1)std::sort(kd+a,kd+b,[&](u32 x,u32 y){return TX[14][A[x]][ms[x]]<TX[14][A[y]][ms[y]];});if(rec[i].kind>5){auto&t=txt[i];u32 q=o.nodes;u16 l=t.size();TEXTS.insert(TEXTS.end(),(u8*)&q,(u8*)&q+4);TEXTS.insert(TEXTS.end(),(u8*)&l,(u8*)&l+2);TEXTS.insert(TEXTS.end(),t.begin(),t.end());}return b-a;};
 // 주의: 표본은 모두 15줄이라 정렬 · 이동에 TX[14] 를 쓴다
 for(u32 r=0;r<n;r++){if(par[r]>=0)continue;auto&R=rst[r];ROOTS.insert(ROOTS.end(),R.begin(),R.end());u32 k=ent(r);o.node(rec[r],0,k,true,z);st.push_back({r,cn[r]});while(!st.empty()){auto&t=st.back();if(t.second==cn[t.first+1]){st.pop_back();continue;}u32 c=kd[t.second++],pp=t.first;u32 kk=ent(c);o.node(rec[c],TX[14][A[c]][ms[c]],kk,false,rec[pp]);st.push_back({c,cn[c]});}}
 free(cn);free(kd);free(A);free(par);free(ct);free(ms);free(rec);seal(o);return o.nodes;}
// 트리를 옛 DB 의 키 · 기록 바이트로 되돌려 대조값을 낸다(8대칭 비트판을 단계마다 이어 간다)
struct BB{u64 b[2][4];};static BB ST[512][8];
static inline void sb(BB&b,int c,int p){b.b[c][p>>6]|=1ull<<(p&63);}
static inline bool lt(const BB&a,const BB&b){for(int c=0;c<2;c++)for(int i=0;i<4;i++){u64 d=a.b[c][i]^b.b[c][i];if(d)return a.b[c][i]&(d&-d);}return false;}
X(treedig) int treedig(u8*f,u32 len){DG[0]=DG[1]=0;u32 n=0;bool ok=walk(f,len,[&](u32,int d,Lv*st,u8 mv,const u8*rs,u32,const u8*tx,u32 tl){Lv&L=st[d];BB*c=ST[d];if(d==0){memset(c,0,sizeof(ST[0]));int nb=(L.n+1)/2;for(int j=0;j<L.n;j++)for(int t=0;t<8;t++)sb(c[t],j>=nb,TX[L.s][t][rs[j]]);}else{memcpy(c,ST[d-1],sizeof(ST[0]));for(int t=0;t<8;t++)sb(c[t],!(L.n&1),TX[L.s][t][mv]);}int m=0;for(int t=1;t<8;t++)if(lt(c[t],c[m]))m=t;static u8 k[1100],r[70000];k[0]=L.rule;k[1]=k[2]=L.s+1;int o=3;for(int q=0;q<2;q++)for(int i=0;i<4;i++)for(u64 b=c[m].b[q][i];b;b&=b-1){int p=i*64+__builtin_ctzll(b);k[o++]=p>>4;k[o++]=p&15;}int rl=L.r.kind>5?5:L.r.kind;r[0]=L.r.lab;memcpy(r+1,&L.r.v,2);memcpy(r+3,&L.r.d,2);if(tl){memcpy(r+5,tx,tl);rl=5+tl;}dig(k,o,r,rl);n++;});return ok?n:-1;}
// 옛 DB 의 모든 국면을 색인에 물어 기록이 같은지 본다(엔진 조회 경로)
X(lookupall) u32 lookupall(u8*f,u32 len){u32 bad=0;legacy(f,len,[&](u32,const u8*K,int m,const u8*R,u16 rl){Vec v{};int s=K[1]-1,nb=(m+1)/2;for(int j=0;j<m;j++)xs(v,j<nb?0:1,K[3+2*j]<<4|K[4+2*j],s);bool hit;Slot*p=IX.find(mix(mn(v),K[0],s),hit);if(!hit){bad++;return;}Rec r=Index::get(p);i16 V=0,D=0;if(rl>=3)memcpy(&V,R+1,2);if(rl>=5)memcpy(&D,R+3,2);if((rl&&r.lab!=R[0])||r.v!=V||r.d!=D||r.kind!=(rl>5?6:rl))bad++;});return bad;}
X(misses) u32 misses(u32 n){u32 c=0;u64 s=88172645463325252ull;for(u32 i=0;i<n;i++){s^=s<<13;s^=s>>7;s^=s<<17;bool h;IX.find(s*0x9e3779b97f4a7c15ull,h);c+=h;}return c;}
// ── 바뀐 것 n 건 만들고(절반 고침 · 절반 새 자식) 저널을 적은 뒤, 흘려 접기
struct Dirty{u8 st[256];u16 n;u8 s,rule;Rec r;bool nu;};static vector<Dirty> DQ;static vector<u8> JR;
X(edit) u32 edit(u8*f,u32 len,u32 every){DQ.clear();static u8 path[512];static const u8*root;static int rn;walk(f,len,[&](u32 i,int d,Lv*st,u8 mv,const u8*rs,u32,const u8*,u32){if(!d){root=rs;rn=st[0].n;}path[d]=mv;if(i%every)return;Lv&L=st[d];if(L.n>200||L.r.kind<5)return;Dirty q;u8 b[256],w[256];int nb=0,nw=0,h=(rn+1)/2;for(int j=0;j<rn;j++)(j<h?b[nb++]:w[nw++])=root[j];for(int k=1;k<=d;k++)((rn+k)&1?b[nb++]:w[nw++])=path[k];bool nu=(i/every)&1;if(nu){bool oc[256]={};for(int j=0;j<nb;j++)oc[b[j]]=1;for(int j=0;j<nw;j++)oc[w[j]]=1;int p=-1;for(int x=0;x<=L.s&&p<0;x++)for(int y=0;y<=L.s;y++){int c=((x*7+i)%(L.s+1))<<4|((y*4+i)%(L.s+1));if(oc[c])continue;Vec v=L.v;xs(v,L.n&1,c,L.s);bool hit;IX.find(mix(mn(v),L.rule,L.s),hit);if(!hit){p=c;break;}}if(p<0)return;(L.n&1?w[nw++]:b[nb++])=p;}memcpy(q.st,b,nb);memcpy(q.st+nb,w,nw);q.n=nb+nw;q.s=L.s;q.rule=L.rule;q.r=Rec{255,5,i16(i%700-350),i16((i%30)<<2|3)};DQ.push_back(q);});return DQ.size();}
static u64 hashD(const Dirty&q,Vec&v){memset(&v,0,64);int nb=(q.n+1)/2;for(int j=0;j<q.n;j++)xs(v,j<nb?0:1,q.st[j],q.s);return mix(mn(v),q.rule,q.s);}
X(apply) u32 apply(){JR.clear();for(auto&q:DQ){Vec v;u64 h=hashD(q,v);bool hit;Slot*s=IX.find(h,hit);q.nu=!hit;Index::put(s,h,q.r);IX.n+=!hit;JR.push_back(q.rule);JR.push_back(q.s);JR.push_back(q.n);JR.insert(JR.end(),q.st,q.st+q.n);JR.insert(JR.end(),(u8*)&q.r,(u8*)&q.r+sizeof(Rec));}u64 x=XXH64(JR.data(),JR.size(),0);JR.insert(JR.end(),(u8*)&x,(u8*)&x+8);return JR.size();}
X(compact) int compact(u8*f,u32 len,int level){struct C{u32 q;u8 s;};std::unordered_map<u64,vector<C>> kid;std::unordered_map<u64,u32> own;vector<Vec> DV(DQ.size());vector<u8> done(DQ.size()),isold(DQ.size());static vector<u64> bf;bf.assign(1<<18,0);auto bs=[&](u64 h){bf[h>>46]|=1ull<<(h>>40&63);};auto bt=[&](u64 h){return bf[h>>46]>>(h>>40&63)&1;};for(u32 i=0;i<DQ.size();i++){u64 h=hashD(DQ[i],DV[i]);own[h]=i;bs(h);isold[i]=!DQ[i].nu;}
 for(u32 i=0;i<DQ.size();i++){Dirty&q=DQ[i];if(!q.nu)continue;int nb=(q.n+1)/2,B=q.n&1;for(int j=B?0:nb,e=B?nb:q.n;j<e;j++){Vec v=DV[i];xs(v,!B,q.st[j],q.s);u64 h=mix(mn(v),q.rule,q.s);bool hit;IX.find(h,hit);if(!hit)continue;auto o=own.find(h);if(o!=own.end()&&DQ[o->second].nu)continue;kid[h].push_back({i,q.st[j]});bs(h);break;}}
 // 이미 있던 국면은 고침일 뿐이다 → 먼저 훑어 표시하지 않고, 색인에 새로 든 것만 자식으로 붙인다
 Out o;o.level=level;vector<u8> nr;vector<u8> nt;static Rec cur[512];static const Rec z{0,0,0,0};bool ok;
 ok=walk(f,len,[&](u32,int d,Lv*st,u8 mv,const u8*rs,u32 kids,const u8*tx,u32 tl){Lv&L=st[d];u64 h=mix(mn(L.v),L.rule,L.s);Rec r=L.r;bool m=bt(h);auto it=m?own.find(h):own.end();if(it!=own.end()){r=DQ[it->second].r;done[it->second]=1;}cur[d]=r;static vector<std::pair<u32,u8>> add;add.clear();auto k=m?kid.find(h):kid.end();if(k!=kid.end())for(auto&c:k->second){if(done[c.q]||isold[c.q])continue;Vec v=DV[c.q];Dirty&q=DQ[c.q];xs(v,!(q.n&1),c.s,q.s);int t=0;while(t<8&&v.h[t]!=L.v.h[0])t++;done[c.q]=1;add.push_back({c.q,TX[q.s][t][c.s]});}
  if(!d){ROOTS.size();nr.push_back(L.rule);nr.push_back(L.s+1);nr.push_back(L.n);nr.insert(nr.end(),rs,rs+L.n);}if(tl&&r.kind>5){u32 q=o.nodes;u16 l=tl;nt.insert(nt.end(),(u8*)&q,(u8*)&q+4);nt.insert(nt.end(),(u8*)&l,(u8*)&l+2);nt.insert(nt.end(),tx,tx+tl);}
  o.node(r,mv,kids+add.size(),!d,d?cur[d-1]:z);for(auto&a:add)o.node(DQ[a.first].r,a.second,0,false,r);});
 if(!ok)return -1;for(u32 i=0;i<DQ.size();i++)if(!done[i])return -3;ROOTS=nr;TEXTS=nt;seal(o);return o.nodes;}
