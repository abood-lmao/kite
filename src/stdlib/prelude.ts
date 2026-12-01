export const PRELUDE_FILE = 'std/prelude.kite';

export const PRELUDE_SOURCE = `fn abs(x: i32) -> i32 {
  if x < 0 { -x } else { x }
}

fn min(a: i32, b: i32) -> i32 {
  if a < b { a } else { b }
}

fn max(a: i32, b: i32) -> i32 {
  if a > b { a } else { b }
}

fn clamp(x: i32, lo: i32, hi: i32) -> i32 {
  if x < lo { lo } else { if x > hi { hi } else { x } }
}

fn gcd(a: i32, b: i32) -> i32 {
  var x = abs(a);
  var y = abs(b);
  while y != 0 {
    let t = x % y;
    x = y;
    y = t;
  }
  x
}

fn to_string(n: i32) -> string {
  if n == 0 {
    return "0";
  }
  if n == -2147483648 {
    return "-2147483648";
  }
  var neg = false;
  var x = n;
  if x < 0 {
    neg = true;
    x = -x;
  }
  var s = "";
  while x > 0 {
    let d = x % 10;
    s = from_char(48 + d) + s;
    x = x / 10;
  }
  if neg { "-" + s } else { s }
}

fn println(s: string) {
  print(s);
  print("\\n");
}
`;
